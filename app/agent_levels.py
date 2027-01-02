"""Who is calling this app, and each agent's own mail level (wizard-os#2076).

The same file, byte for byte, in wizard-google, wizard-microsoft, wizard-connectors, wizard-mail and wizard-calendar:
copy it to all five after a change.

Who is calling comes from a key, never from a name the caller gives itself (wizard-os spec/PERMISSIONS.md layer 2):
- The Agent Service gateway shows its key (`X-Wizard-Grant`, hashed in this app's grants file as
  `from: host:agent-service`). Only with a known key is the agent in `X-Wizard-Agent` believed.
- A Wizard app shows its own grant (`from: <app id>`). Alone it is the owner's tap in that app. With `X-Wizard-Agent`
  the app passes on an agent the gateway named to it, and that agent's level counts.
- Anything else is refused once the gateway's row is in the file. A box whose App Manager has not written that row yet
  keeps its tools: such a call is the main agent, whatever name it gives.

Levels: the main agent has the level the app always kept. Agents that were there when the app got a level per agent
keep the level all agents shared then. An agent made later starts at No access until the owner picks one.
The owner sees and sets every one of them: an agent is listed once it has called, and one row (OTHERS) holds the level
of the earlier agents that are not listed.
"""
import hashlib
import hmac
import json
import os
import re
import stat
import threading
import time
import urllib.parse
from pathlib import Path

GATEWAY = 'host:agent-service'  # outside the app-id namespace: no app's grant can produce this row
MAIN = 'main'
MAIN_NAMES = ('main', 'hermes')  # the gateway calls the main agent "hermes"
AGENT_ID = re.compile(r'[a-z0-9][a-z0-9_-]{0,63}')
APP_ID = re.compile(r'[a-z0-9][a-z0-9-]{1,40}')
KEY = re.compile(r'[A-Za-z0-9_.~+/=-]{16,512}')
SHA256_HEX = re.compile(r'[0-9a-f]{64}')
MAX_GRANTS_FILE = 256 * 1024
KEY_REFUSED = 'gateway_grant_required'
MAX_AGENTS = 200
DAY = 86400
NO_LABEL = 'This agent'  # what the gateway sends for an agent without a label
SHOWN_DAYS = 30  # Settings drops an agent at No access that has not called for this long
OTHERS = '_before'  # the row for all earlier agents that are not listed; no agent id starts with _

LEVELS = ('no_access', 'read_only', 'draft_only')
DEFAULT = 'draft_only'  # the main agent's, until the owner picks
LABELS = {'no_access': 'No access', 'read_only': 'Read-only', 'draft_only': 'Draft only'}
WHAT = {'no_access': 'Agents can\'t read your mail.',
        'read_only': 'Agents read and search your mail. They can\'t draft or send.',
        'draft_only': 'Agents read, sort and write drafts. Only you send, from Mail.'}
RANK = {level: n for n, level in enumerate(LEVELS)}
PER_AGENT_META = {'wizard/per_agent': True}  # on a tools/list answer: it is this agent's own list


class Refused(Exception):
    def __init__(self, status, code, message):
        super().__init__(code)
        self.status, self.code, self.message = status, code, message


class Agent(str):
    """`agent:<id>`, with what the gateway says about that agent: its label and when it was made (epoch seconds, 0 =
    before that was kept, None = an older Agent Service did not say)."""
    label, since = '', None

    @classmethod
    def named(cls, name, label='', since=None):
        caller = cls('agent:' + (name or MAIN))
        caller.label, caller.since = label, since
        return caller

    @classmethod
    def sent(cls, headers):
        """The agent a request names. Only for a request whose key was checked."""
        name, since = (headers.get('X-Wizard-Agent') or '').strip().lower(), headers.get('X-Wizard-Agent-Since') or ''
        if name and not AGENT_ID.fullmatch(name):
            raise Refused(400, 'invalid_agent', 'Invalid agent name.')
        return cls.named(name, _label(headers.get('X-Wizard-Agent-Label')), int(since) if re.fullmatch(r'[0-9]{1,12}', since) else None)


def relay(caller):
    """Headers that pass this agent on to another app. Only ever sent together with this app's own grant."""
    out = {'X-Wizard-Agent': str(caller).split(':', 1)[1]}
    if getattr(caller, 'label', ''):
        out['X-Wizard-Agent-Label'] = urllib.parse.quote(caller.label)
    if getattr(caller, 'since', None) is not None:
        out['X-Wizard-Agent-Since'] = str(caller.since)
    return out


class Relay:
    """Passes the agents a front end (Mail, Calendar) was called by on to one source app, with the front end's grant. An
    older source takes that grant for the owner's own tap whatever name comes with it, so an agent's call carries it only
    after the source said it knows the difference (`per_agent_callers` in its status)."""
    TRUSTED_S = 300

    def __init__(self, status):
        self.status, self.known = status, (False, 0)  # status(headers) -> the source's status; (answer, trusted until)

    def _takes_agents(self, grant):
        known, until = self.known
        if until < time.monotonic():
            known = self.status({'X-Wizard-Grant': grant}).get('per_agent_callers') is True
            self.known = (known, time.monotonic() + self.TRUSTED_S)
        return known

    def send(self, caller, grant, call):
        """call(headers) for this agent. Errors are the app's own, with a `code`."""
        named = relay(caller)
        if not grant or not self._takes_agents(grant):
            try:
                return call(named)
            except Exception as error:
                if not grant or getattr(error, 'code', None) != KEY_REFUSED:
                    raise
                self.known = (False, 0)  # the source was updated since it was asked
                if not self._takes_agents(grant):
                    raise
        return call({'X-Wizard-Grant': grant, **named})


class Grants:
    """This app's grants file, written by the App Manager: `incoming: [{from, sha256}]`, key hashes only. Read for every
    call, so a new or withdrawn key counts at once."""

    def __init__(self, path):
        self.path = path

    def rows(self):
        """{sha256: from}; {} without a file; None when the file can't be trusted."""
        try:
            fd = os.open(self.path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        except (FileNotFoundError, TypeError):
            return {}
        except OSError:
            return None
        if not stat.S_ISREG(os.fstat(fd).st_mode):  # also a folder, which Docker makes for a missing mounted file
            os.close(fd)
            return None
        with os.fdopen(fd, 'rb') as f:
            raw = f.read(MAX_GRANTS_FILE + 1)
        try:
            if len(raw) > MAX_GRANTS_FILE:
                return None
            rows = json.loads(raw).get('incoming', [])
            return {r['sha256']: r['from'] for r in rows if isinstance(r, dict) and SHA256_HEX.fullmatch(str(r.get('sha256')))
                    and (r.get('from') == GATEWAY or APP_ID.fullmatch(str(r.get('from'))))}
        except (ValueError, TypeError, AttributeError, RecursionError):
            return None

    def caller(self, token):
        """The app id a grant belongs to, or None (also for the gateway's key)."""
        who = self._owner(token, self.rows() or {})
        return None if who == GATEWAY else who

    @staticmethod
    def _owner(token, rows):
        if not isinstance(token, str) or not KEY.fullmatch(token):
            return None
        digest, found = hashlib.sha256(token.encode()).hexdigest(), None
        for want, who in rows.items():
            if hmac.compare_digest(want, digest):
                found = who
        return found

    def resolve(self, headers):
        """'app:<id>' for the owner's tap in another app, else an Agent. Raises Refused."""
        rows, token = self.rows(), headers.get('X-Wizard-Grant')
        who = self._owner(token, rows or {})
        if who:
            if who != GATEWAY and not (headers.get('X-Wizard-Agent') or '').strip():
                return 'app:' + who
            return Agent.sent(headers)
        if rows is None or GATEWAY in rows.values():
            raise Refused(401, KEY_REFUSED, 'Agents reach this app through the Wizard gateway (mcp__wizard__...), not directly.')
        return Agent.named(MAIN)


def _label(value):
    text = re.sub(r'[\x00-\x1f\x7f]', ' ', urllib.parse.unquote(str(value or '')))
    return ' '.join(text.split())[:60]


# ---------- levels: plain functions on the document an app keeps its levels in ----------
# {"mail": <the main agent's level>, "agents": {<id>: {"label", "since", "seen", "mail"?}},
#  "before": {"at": <epoch seconds>, "mail": <the level all agents shared until then>}}

def agent_id(caller):
    name = str(caller or '').split(':', 1)[-1]
    return MAIN if name in MAIN_NAMES else name


def start(doc, level, existing, now=None):
    """Once, when the app first runs with a level per agent. `existing`: an update of an app in use, not a fresh one."""
    if 'agents' in doc:
        return False
    doc['agents'] = {}
    if existing:
        doc['before'] = {'at': int(time.time() if now is None else now), 'mail': level}
    return True


def _row(doc, name):
    row = doc['agents'].get(name) if isinstance(doc.get('agents'), dict) else None
    return row if isinstance(row, dict) else {}


def level(doc, caller, main):
    """This caller's mail level; `main` is the main agent's."""
    name = agent_id(caller)
    if name == MAIN:
        return main
    row, since = _row(doc, name), getattr(caller, 'since', None)
    if since is not None and row.get('since') not in (None, since):
        row = {}  # another agent had this name before
    return _level(doc, row, row.get('since') if since is None else since)


def _earlier(doc, since):
    """Was this agent there before the app got a level per agent? An Agent Service that does not say since when counts as
    yes, so no agent loses its mail because this app updated first. Once it says, an agent made later is at No access."""
    return isinstance(doc.get('before'), dict) and (since is None or since <= doc['before'].get('at', -1))


def _level(doc, row, since):
    if 'mail' in row:
        return row['mail']
    return doc['before'].get('mail', 'no_access') if _earlier(doc, since) else 'no_access'


def seen(doc, caller, now=None):
    """Remember a named agent, so Settings can list it. True when the document changed."""
    if not isinstance(caller, Agent) or not isinstance(doc.get('agents'), dict):
        return False
    name, now = agent_id(caller), int(time.time() if now is None else now)
    had = _row(doc, name)
    if not had and len(doc['agents']) >= MAX_AGENTS:
        unpicked = [n for n, r in doc['agents'].items() if not isinstance(r, dict) or 'mail' not in r]
        if not unpicked:
            return False
        # The one that called longest ago. Its level does not change: that follows from when it was made.
        del doc['agents'][min(unpicked, key=lambda n: _row(doc, n).get('seen', 0))]
    row = dict(had)
    if caller.since is not None:
        if had.get('since') not in (None, caller.since):
            row = {}  # another agent had this name before: its level is not this one's
        row['since'] = caller.since
    row['label'] = caller.label or row.get('label', '')
    row['seen'] = had['seen'] if isinstance(had.get('seen'), int) and now - had['seen'] < DAY else now
    if row == had:
        return False
    doc['agents'][name] = row
    return True


def choose(doc, value, agent, main):
    """The owner picks a level. For one agent: that agent's. Without an agent (a screen that shows one level for all):
    the main agent's, and every other agent above it comes down to it; nobody is raised. Returns the main level."""
    doc.setdefault('agents', {})
    if agent is not None:
        name = agent_id(str(agent))
        if name == MAIN:
            return value
        if name == OTHERS and isinstance(doc.get('before'), dict):
            for row in doc['agents'].values():  # the listed agents have their own row: this one does not move them
                if _earlier(doc, row.get('since')):
                    row.setdefault('mail', doc['before'].get('mail', 'no_access'))
            doc['before']['mail'] = value
            return main
        if not AGENT_ID.fullmatch(name):
            raise Refused(400, 'invalid_agent', 'Invalid agent name.')
        # Also an agent that has not called here yet: the owner's pick counts from its first call.
        doc['agents'][name] = {'label': '', 'seen': int(time.time()), **_row(doc, name), 'mail': value}
        return main
    for row in doc['agents'].values():
        if RANK.get(_level(doc, row, row.get('since')), 0) > RANK[value]:
            row['mail'] = value
    before = doc.get('before')
    if isinstance(before, dict) and RANK.get(before.get('mail'), 0) > RANK[value]:
        before['mail'] = value
    return value


def listed(doc, main, now=None):
    """The rows for Settings: the main agent, every other agent that can use mail or called lately, and the earlier
    agents that are not listed. So nobody has access the owner can't see here."""
    now = time.time() if now is None else now
    agents = doc.get('agents') if isinstance(doc.get('agents'), dict) else {}
    called = lambda row, name: name if row.get('label') in (None, '', NO_LABEL) else row['label']
    out = [{'id': MAIN, 'label': called(_row(doc, MAIN), 'Main agent'), 'level': main, 'main': True}]
    others = [{'id': name, 'label': called(row, name), 'level': _level(doc, row, row.get('since')), 'main': False}
              for name, row in agents.items() if name != MAIN and AGENT_ID.fullmatch(name) and isinstance(row, dict)]
    out += sorted((r for r in others if r['level'] != 'no_access' or now - agents[r['id']].get('seen', 0) < SHOWN_DAYS * DAY),
                  key=lambda r: r['label'].casefold())
    if isinstance(doc.get('before'), dict):
        out.append({'id': OTHERS, 'label': 'Other agents', 'level': doc['before'].get('mail', 'no_access'), 'main': False, 'others': True})
    return [{**r, 'level_label': LABELS.get(r['level'], LABELS['no_access'])} for r in out]


class MailLevels:
    """The levels one app keeps, in a JSON file (0600) on the box. Missing file = the default for the main agent; an
    unreadable or corrupt one = No access for everyone."""

    def __init__(self, path):
        self.path, self.lock, self.existing = Path(path), threading.RLock(), None

    def _doc(self):
        """The saved document, or None when the file can't be trusted."""
        try:
            value = json.loads(self.path.read_text())
        except FileNotFoundError:
            return {}
        except (OSError, ValueError):
            return None
        return value if isinstance(value, dict) and value.get('version', 1) == 1 else None

    def _save(self, doc):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_name('.' + self.path.name + '.tmp')
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, 'w') as f:
            json.dump({**doc, 'version': 1}, f)
            f.flush()
            os.fsync(f.fileno())
        os.chmod(tmp, 0o600)
        os.replace(tmp, self.path)

    def _quietly(self, change):
        with self.lock:
            doc = self._doc()
            if doc is not None and change(doc):
                try:
                    self._save(doc)
                except OSError:
                    pass  # a folder that can't be written yet: `seen` tries again at the next call

    def start(self, existing):
        """The first run with a level per agent. `existing`: this app was in use before."""
        self.existing = existing
        self._quietly(self._begin)

    def started(self):
        doc = self._doc()
        return doc is None or 'agents' in doc

    def _begin(self, doc):
        return self.existing is not None and start(doc, self.level(), self.existing or bool(doc))

    def seen(self, caller):
        """An agent called: Settings lists it from now on."""
        self._quietly(lambda doc: self._begin(doc) | seen(doc, caller))

    def level(self, caller=None):
        """One agent's level; without a caller the main agent's."""
        doc = self._doc()
        found = 'no_access' if doc is None else level(doc, caller or 'agent:main', doc.get('mail', DEFAULT))
        return found if found in RANK else 'no_access'

    def set_mail(self, value, agent=None):
        """Owner only: one agent's level, or without `agent` the one level for all (`choose`)."""
        if not isinstance(value, str) or value not in RANK:
            raise Refused(400, 'invalid_level', 'Choose No access, Read-only or Draft only.')
        with self.lock:
            main, doc = self.level(), self._doc() or {}  # the owner's pick replaces a corrupt file
            doc['mail'] = choose(doc, value, agent, main)
            self._save(doc)

    def mail_view(self):
        """For the owner's Settings."""
        main = self.level()
        return {'mail': main, 'level': main, 'label': LABELS[main], 'what': WHAT[main], 'default': DEFAULT,
                'agents': listed(self._doc() or {}, main),
                'levels': [{'id': x, 'label': LABELS[x], 'what': WHAT[x], 'recommended': x == DEFAULT} for x in LEVELS]}
