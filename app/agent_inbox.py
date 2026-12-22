"""Mail watcher for the agent inbox (wizard-mail#26; on for everyone, its switch `agent-inbox-events` is gone).

Mail is the first app watcher of the Agent Service's alert rules (wizard-agent-service#552): each new incoming mail is
posted once as a candidate event to `POST /wizard/v1/agent-inbox/events`, where the Service decides what reaches
Alerts and what waits for the next sweep. Only the subject, the sender and a short snippet leave Mail, never the body.

- New means: unread in an inbox and first seen after the watcher's first check. That first check takes the mail
  already waiting as seen (no flood of old mail); mail older than MAX_AGE_S is never posted.
- The same message posted again is the same record at the Service (source app + item), so a retry is safe.
- Quiet newsletters (switch `quiet-newsletters`, off by default; wizard-mail#67): routine newsletters (Gmail's
  Promotions, Social and Forums tabs, or a bulk sender or subject) stay in Mail and are not posted. Mail that reads as
  an account or security notice (sign-in, password, code, failed payment, fraud) is always posted.
- 404 (the owner's `wizard/agent-inbox` switch is off), a refusal or an unreachable Service: post nothing more
  until the next check; the unposted mail is tried again then.
Stdlib only.
"""
import datetime
import json
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

RETIRED_SWITCH = 'agent-inbox-events'  # on for everyone since Mail 0.12.0; a saved state for it is cleared
EVENTS_PATH = '/wizard/v1/agent-inbox/events'
DEFAULT_SERVICE = 'http://wizard-agent-service:8787'
CHECK_S = 120          # how often Mail looks for new mail (its unread snapshot refreshes every minute)
MAX_AGE_S = 2 * 86400  # older mail is never a candidate event
SEEN_MAX = 2000        # message keys remembered, newest last
SNIPPET_MAX = 200
STATE_FILE = 'agent-inbox.json'
PAYMENT_FAILED = re.compile(
    r'payment\s+(?:has\s+|was\s+)?(?:failed|declined|unsuccessful|could\s+not\s+be\s+processed)|failed\s+payment|'
    r'payment\s+failure|card\s+(?:was\s+|has\s+been\s+)?declined|unable\s+to\s+(?:process|charge)\s+your\s+(?:payment|card)',
    re.IGNORECASE)

# Quiet newsletters (wizard-mail#67): what counts as a routine newsletter, and what is never quieted.
ROUTINE_LABELS = {'CATEGORY_PROMOTIONS', 'CATEGORY_SOCIAL', 'CATEGORY_FORUMS'}
BULK_LOCAL = re.compile(r'^(?:newsletters?|news|digest|weekly|daily|marketing|promo(?:tions?)?|offers?|deals|'
                        r'specials|community|events|webinars?|mailer)(?:[._+-].*)?$', re.IGNORECASE)
BULK_DOMAIN = re.compile(r'(?:^|\.)(?:substack\.com|beehiiv\.com|mailchimp\.com|mcsv\.net|mcdlv\.net|list-manage\.com|'
                         r'convertkit\.com|ck\.page|kit\.com|mailerlite\.com|sendinblue\.com|brevo\.com|klaviyomail\.com|'
                         r'e\.medium\.com)$|^(?:news|newsletters?)\.[a-z0-9-]+\.[a-z.]+$', re.IGNORECASE)
BULK_SUBJECT = re.compile(r'\b(?:newsletter|digest|weekly (?:roundup|recap|update)|this week in|issue (?:#|no\.? ?)\d+|'
                          r'unsubscribe|% off|sale ends|limited time)\b', re.IGNORECASE)
ALWAYS_POST = re.compile(
    r'\b(?:security|sign[- ]?in|signed in|log[- ]?in|logged in|password|passcode|verif\w*|one[- ]time|2fa|two[- ]factor|'
    r'2-step|(?:your|security|login|sign[- ]in|access|confirmation) code|otp|fraud\w*|suspicious|unusual activity|'
    r'new device|locked|suspended|compromised|unauthori[sz]ed|'
    r'account (?:alert|notice|access|recovery|change|update|deleted|closed|disabled))\b', re.IGNORECASE)


def is_routine(m):
    """True for a routine newsletter Mail keeps to itself when quiet-newsletters is on (wizard-mail#67). Account,
    security and payment notices are never routine, whatever tab or sender they come from."""
    sender = m.get('from') if isinstance(m.get('from'), dict) else {}
    subject, snippet = _clip(m.get('subject'), 300), _clip(m.get('snippet') or m.get('preview'), SNIPPET_MAX)
    text = f'{subject}\n{snippet}'
    if ALWAYS_POST.search(text) or PAYMENT_FAILED.search(text):
        return False
    labels = {str(x).upper() for x in m.get('labels') or [] if isinstance(x, str)}
    if labels & ROUTINE_LABELS:
        return True
    email = _clip(sender.get('email'), 200).lower()
    local, _, domain = email.rpartition('@')
    return bool((local and BULK_LOCAL.match(local)) or (domain and BULK_DOMAIN.search(domain)) or BULK_SUBJECT.search(subject))


def _clip(value, limit):
    return re.sub(r'\s+', ' ', str(value or '')).strip()[:limit]


def _epoch(value):
    try:
        return datetime.datetime.fromisoformat(str(value).replace('Z', '+00:00')).timestamp()
    except (TypeError, ValueError):
        return None


def message_key(m):
    return f"{m.get('account')}:{m.get('id')}"


def event_for(m):
    """The candidate event for one unread message (subject, sender and a short snippet; never the body)."""
    sender = m.get('from') if isinstance(m.get('from'), dict) else {}
    subject = _clip(m.get('subject'), 200) or '(no subject)'
    snippet = _clip(m.get('snippet') or m.get('preview'), SNIPPET_MAX)
    kind = 'payment_failed' if PAYMENT_FAILED.search(f'{subject}\n{snippet}') else 'mail'
    link = ('/wizard-mail/#msg=' + urllib.parse.quote(str(m.get('account')), safe='') + ':'
            + urllib.parse.quote(str(m.get('id')), safe=''))
    return {'type': kind, 'source': {'app': 'wizard-mail', 'item': message_key(m)[:300]},
            'sender': {'name': _clip(sender.get('name'), 120), 'email': _clip(sender.get('email'), 200)},
            'title': subject, 'ask': snippet or subject, 'link': link, 'privacy_class': 'private'}


class Watcher:
    def __init__(self, mailbox, data_dir, service=DEFAULT_SERVICE, token='', clock=time.time, post=None,
                 quiet_newsletters=None):
        self.mailbox, self.clock = mailbox, clock
        self.quiet_newsletters = quiet_newsletters or (lambda: False)  # the owner's quiet-newsletters switch
        self.path = Path(data_dir) / STATE_FILE
        self.url = (service or DEFAULT_SERVICE).rstrip('/') + EVENTS_PATH
        self.token = token
        self.post = post or self._post
        self.lock = threading.Lock()
        self.last = {}

    # ---- state on the box: whether the watcher has taken the mail waiting at its first check (armed), and the message keys already handled ----
    def _load(self):
        try:
            state = json.loads(self.path.read_text())
        except (OSError, ValueError):
            state = {}
        state = state if isinstance(state, dict) else {}
        seen = [k for k in state.get('seen') or [] if isinstance(k, str)]
        return {'armed': state.get('armed') is True, 'seen': seen}

    def _save(self, state):
        state['seen'] = state['seen'][-SEEN_MAX:]
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.path.with_name('.' + STATE_FILE + '.tmp')
            tmp.write_text(json.dumps(state))
            tmp.replace(self.path)
        except OSError:
            pass  # read-only or full data volume: the next check tries again (the Service dedupes repeats)

    def _post(self, event):
        headers = {'Content-Type': 'application/json', 'Accept': 'application/json'}
        if self.token:
            headers['Authorization'] = f'Bearer {self.token}'
        request = urllib.request.Request(self.url, json.dumps(event).encode(), headers, method='POST')
        try:
            with urllib.request.urlopen(request, timeout=10) as response:
                return response.status
        except urllib.error.HTTPError as error:
            return error.code
        except (OSError, ValueError):
            return 0  # unreachable

    def check(self):
        """One look for new mail. Returns what happened (also kept in self.last)."""
        with self.lock:
            state = self._load()
            try:
                messages, _more = self.mailbox.unread(wait=30)
            except Exception:  # noqa: BLE001 - sources down or still loading: try at the next check
                self.last = {'state': 'no_mail_yet'}
                return self.last
            seen = set(state['seen'])
            if not state['armed']:
                state['seen'] += [message_key(m) for m in messages if message_key(m) not in seen]
                state['armed'] = True
                self._save(state)
                self.last = {'state': 'armed', 'waiting': len(messages)}
                return self.last
            posted, quiet, paused = 0, 0, None
            now = self.clock()
            try:
                hush = self.quiet_newsletters() is True
            except Exception:  # noqa: BLE001 - an unreadable switch is off
                hush = False
            for m in reversed(messages):  # oldest first
                key = message_key(m)
                if key in seen:
                    continue
                at = _epoch(m.get('date'))
                if at is not None and now - at > MAX_AGE_S:
                    state['seen'].append(key)
                    seen.add(key)
                    continue
                if hush and is_routine(m):
                    # A routine newsletter stays in Mail: handled, never posted (also not later with the switch off).
                    state['seen'].append(key)
                    seen.add(key)
                    quiet += 1
                    continue
                status = self.post(event_for(m))
                if 200 <= status < 300 or status in (400, 413, 422):
                    # Taken, or an event the Service will never take: don't send it again.
                    state['seen'].append(key)
                    seen.add(key)
                    posted += 200 <= status < 300
                    continue
                paused = 'agent_inbox_off' if status == 404 else 'unreachable' if status == 0 else f'refused_{status}'
                break  # post nothing more until the next check
            self._save(state)
            self.last = {'state': 'paused' if paused else 'ok', 'posted': posted, **({'quiet': quiet} if quiet else {}),
                         **({'reason': paused} if paused else {})}
            return self.last

    def run(self, every=CHECK_S, stop=None):
        stop = stop or threading.Event()
        while not stop.wait(every):
            try:
                self.check()
            except Exception:  # noqa: BLE001 - the watcher never takes Mail down
                pass
