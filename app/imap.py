"""IMAP accounts in Mail (wizard-mail#75; on for everyone since 0.21.0).

An owner connects any mailbox that speaks IMAP (server, port, user name, password) without moving to Google or
Microsoft. Mail itself is the source for these accounts: `ImapSource` answers the same contract tools the Google and
Microsoft apps answer (status, mail_search, mail_get, mail_update, mail_draft, mail_attachment), so the list, search,
reader, Drafts and the agent tools work unchanged.

- Credentials stay on the Wizard: `Accounts` keeps them in Mail's own data volume (0600), they go only to the IMAP
  server the owner named (TLS: IMAPS or STARTTLS, certificates checked) and are never returned by any route.
- Drafts are saved in the mailbox's own Drafts folder (IMAP APPEND), so the owner's other mail apps see them too.
- Nobody sends from an IMAP account here (no outgoing server in this first step), and agents never may: mail_send is
  refused with "your draft is saved in Drafts". Agents may search, read, sort and write drafts (Draft only).
"""
import base64
import datetime
import email
import email.policy
import email.utils
import imaplib
import json
import os
import re
import secrets
import socket
import ssl
import threading
import time
from email.message import EmailMessage
from pathlib import Path

from agent_levels import LABELS, RANK
from sources import EMAIL, MailError, Source

SOURCE_ID = 'imap'
TIMEOUT = 25
FOLDERS_TTL = 600
MAX_FETCH = 30 * 1024 * 1024
HOST = re.compile(r'^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,62})(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}))*$')
MSG_ID = re.compile(r'^(inbox|drafts|sent|archive|trash|all)\.(\d{1,10})\.(\d{1,10})$')
SPECIAL = {'drafts': '\\drafts', 'sent': '\\sent', 'archive': '\\archive', 'trash': '\\trash', 'all': '\\all'}
# Folder names servers use when they do not mark folders with SPECIAL-USE (RFC 6154), checked in this order.
NAMES = {'drafts': ('Drafts', 'INBOX.Drafts', 'Draft', '[Gmail]/Drafts'),
         'sent': ('Sent', 'INBOX.Sent', 'Sent Items', 'Sent Messages', 'Sent Mail', '[Gmail]/Sent Mail'),
         'archive': ('Archive', 'INBOX.Archive', 'Archives', '[Gmail]/All Mail'),
         'trash': ('Trash', 'INBOX.Trash', 'Deleted Items', 'Deleted Messages', 'Bin', '[Gmail]/Trash'),
         'all': ('[Gmail]/All Mail', 'All Mail')}
LIST_LINE = re.compile(rb'^\((?P<flags>[^)]*)\) (?P<delim>"(?:[^"\\]|\\.)*"|NIL) (?P<name>.+)$')
NO_SEND = ('This account is connected with IMAP only, so Mail cannot send from it yet. Your draft is saved in its '
           'Drafts folder: send it from your usual mail app.')


def _quote(value):
    return '"' + str(value).replace('\\', '\\\\').replace('"', '\\"') + '"'


def _unquote(raw):
    raw = raw.strip()
    if raw.startswith(b'"') and raw.endswith(b'"'):
        raw = re.sub(rb'\\(.)', rb'\1', raw[1:-1])
    return raw.decode('utf-8', 'replace')


# ---------- the owner's IMAP accounts, on this Wizard only ----------
class Accounts:
    """DATA/imap/accounts.json: {email: {email, label, host, port, security, username, password}}. Mode 0600, written
    atomically. Passwords never leave this class except to log in to the account's own server."""

    def __init__(self, data_dir):
        self.path = Path(data_dir) / 'imap' / 'accounts.json'
        self.lock = threading.Lock()

    def _read(self):
        try:
            doc = json.loads(self.path.read_text())
        except (OSError, ValueError):
            return {}
        return {k: v for k, v in doc.items() if isinstance(v, dict)} if isinstance(doc, dict) else {}

    def all(self):
        with self.lock:
            return self._read()

    def get(self, address):
        return self.all().get(address)

    def put(self, entry):
        with self.lock:
            doc = self._read()
            doc[entry['email']] = entry
            self._write(doc)

    def remove(self, address):
        with self.lock:
            doc = self._read()
            found = doc.pop(address, None)
            if found is not None:
                self._write(doc)
            return found is not None

    def _write(self, doc):
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            os.chmod(self.path.parent, 0o700)
            tmp = self.path.with_name('.accounts.json.tmp')
            fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, 'w') as f:
                f.write(json.dumps(doc))
            os.replace(tmp, self.path)
        except OSError:
            raise MailError(500, 'imap_not_saved', 'Mail could not save the account on this Wizard.') from None


def public(entry):
    """An account as the owner's screens see it: never the password."""
    return {'email': entry['email'], 'label': entry.get('label') or '', 'host': entry['host'], 'port': entry['port'],
            'security': entry['security'], 'username': entry['username']}


def clean(fields):
    """The add form's fields, checked: {email, label, host, port, security, username, password}."""
    if not isinstance(fields, dict):
        raise MailError(400, 'invalid_arguments', 'Fill in the account.')
    address = str(fields.get('email') or '').strip().lower()
    if not EMAIL.match(address):
        raise MailError(400, 'invalid_email', 'Check the email address.')
    host = str(fields.get('host') or '').strip().lower().rstrip('.')
    if not HOST.match(host):
        raise MailError(400, 'invalid_host', 'Check the IMAP server name, e.g. imap.example.com.')
    security = fields.get('security') or 'ssl'
    if security not in ('ssl', 'starttls'):
        raise MailError(400, 'invalid_security', 'Choose SSL/TLS or STARTTLS.')
    try:
        port = int(fields.get('port') or (993 if security == 'ssl' else 143))
    except (TypeError, ValueError):
        port = 0
    if not 1 <= port <= 65535:
        raise MailError(400, 'invalid_port', 'Check the port, usually 993.')
    username = str(fields.get('username') or '').strip() or address
    password = fields.get('password')
    if not isinstance(password, str) or not password or len(password) > 1024 or len(username) > 320:
        raise MailError(400, 'invalid_password', 'Type the password (or app password) for this mailbox.')
    label = str(fields.get('label') or '').strip()[:40]
    return {'email': address, 'label': label, 'host': host, 'port': port, 'security': security,
            'username': username, 'password': password}


# ---------- one IMAP session ----------
def tls_context():
    """Certificates are always checked. MAIL_IMAP_CA_FILE adds a CA (a self-hosted server with its own CA)."""
    context = ssl.create_default_context()
    extra = os.environ.get('MAIL_IMAP_CA_FILE')
    if extra:
        context.load_verify_locations(cafile=extra)
    return context


def connect(entry, timeout=TIMEOUT):
    """A logged-in imaplib session for one account."""
    try:
        if entry['security'] == 'ssl':
            conn = imaplib.IMAP4_SSL(entry['host'], entry['port'], ssl_context=tls_context(), timeout=timeout)
        else:
            conn = imaplib.IMAP4(entry['host'], entry['port'], timeout=timeout)
            conn.starttls(ssl_context=tls_context())
    except (OSError, ssl.SSLError, imaplib.IMAP4.error) as error:
        why = 'its certificate is not valid' if isinstance(error, ssl.SSLError) else 'it did not answer'
        raise MailError(503, 'source_unavailable', f'Mail could not reach {entry["host"]}:{entry["port"]} ({why}).',
                        source=SOURCE_ID) from None
    try:
        conn.login(entry['username'], entry['password'])
    except (imaplib.IMAP4.error, OSError):
        _close(conn)
        raise MailError(409, 'imap_login_failed', f'{entry["host"]} refused that user name or password. Some providers '
                        'need an app password for IMAP.', source=SOURCE_ID) from None
    refresh_capabilities(conn)
    return conn


def refresh_capabilities(conn):
    """imaplib reads CAPABILITY once, before login; many servers (Dovecot) only list MOVE and UIDPLUS after it."""
    try:
        status, data = conn.capability()
        if status == 'OK' and data and data[-1]:
            line = data[-1].decode('ascii', 'replace') if isinstance(data[-1], bytes) else str(data[-1])
            conn.capabilities = tuple(line.upper().split())
    except (imaplib.IMAP4.error, OSError):
        pass  # keep what imaplib saw before login


def _close(conn):
    try:
        conn.logout()
    except Exception:  # noqa: BLE001 - a session that is already gone
        pass


def _ok(answer, what='do that'):
    status, data = answer
    if status != 'OK':
        detail = (data[0] if data and isinstance(data[0], bytes) else b'').decode('utf-8', 'replace')[:120]
        raise MailError(502, 'source_error', f'The IMAP server could not {what}.' + (f' ({detail})' if detail else ''),
                        source=SOURCE_ID)
    return data


def _fetched(data):
    """imaplib FETCH data -> [(meta bytes, literal bytes or None)], one per message."""
    out = []
    for item in data or []:
        if isinstance(item, tuple):
            out.append([item[0], item[1]])
        elif isinstance(item, bytes) and item.strip() not in (b'', b')'):
            if out and out[-1][1] is not None and not re.match(rb'^\d+ \(', item):
                out[-1][0] += item
            else:
                out.append([item, None])
        elif isinstance(item, bytes) and out:
            out[-1][0] += item
    return [(meta, lit) for meta, lit in out]


def _iso(value):
    try:
        dt = email.utils.parsedate_to_datetime(value) if value else None
    except (TypeError, ValueError, IndexError):
        dt = None
    if dt is None:
        return ''
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=datetime.timezone.utc)
    return dt.astimezone(datetime.timezone.utc).isoformat()


def _people(value):
    out = []
    for name, addr in email.utils.getaddresses([str(value)] if value else []):
        if addr or name:
            out.append({'name': name, 'email': addr.lower()})
    return out[:100]


def _internal(meta):
    found = re.search(rb'INTERNALDATE "([^"]+)"', meta or b'')
    try:
        dt = datetime.datetime.strptime(found[1].decode().strip(), '%d-%b-%Y %H:%M:%S %z') if found else None
    except ValueError:
        dt = None
    return dt.astimezone(datetime.timezone.utc).isoformat() if dt else ''


class Session:
    """An account's session with its folders resolved; use as a context manager."""

    folder_cache = {}   # email -> (until, {folder key: mailbox name})
    cache_lock = threading.Lock()

    def __init__(self, entry, connector=connect):
        self.entry, self.conn = entry, connector(entry)
        self.uidvalidity = None

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        _close(self.conn)

    def folders(self):
        key = self.entry['email']
        with self.cache_lock:
            hit = self.folder_cache.get(key)
        if hit and hit[0] > time.time():
            return hit[1]
        found = {'inbox': 'INBOX'}
        names = {}
        for line in _ok(self.conn.list(), 'list its folders') or []:
            if isinstance(line, tuple):
                line = line[0] + b' "' + line[1].replace(b'\\', b'\\\\').replace(b'"', b'\\"') + b'"'
            m = LIST_LINE.match(line or b'')
            if not m:
                continue
            flags = m['flags'].decode('ascii', 'replace').lower().split()
            name = _unquote(m['name'])
            if '\\noselect' in flags or '\\nonexistent' in flags:
                continue
            names[name.lower()] = name
            for fkey, flag in SPECIAL.items():
                if flag in flags and fkey not in found:
                    found[fkey] = name
        for fkey, candidates in NAMES.items():
            if fkey not in found:
                hit_name = next((names[c.lower()] for c in candidates if c.lower() in names), None)
                if hit_name:
                    found[fkey] = hit_name
        with self.cache_lock:
            self.folder_cache[key] = (time.time() + FOLDERS_TTL, found)
        return found

    def make(self, name):
        if self.conn.create(_quote(name))[0] != 'OK':
            raise MailError(502, 'source_error', f'This mailbox has no {name} folder and Mail could not make one.', source=SOURCE_ID)
        with self.cache_lock:
            self.folder_cache.pop(self.entry['email'], None)
        return name

    def select(self, fkey, readonly=True, create=False):
        name = self.folders().get(fkey)
        if not name and create and fkey == 'drafts':
            name = self.make('Drafts')
        if not name:
            return None
        _ok(self.conn.select(_quote(name), readonly=readonly), 'open that folder')
        code, value = self.conn.response('UIDVALIDITY')
        self.uidvalidity = int(value[0]) if value and value[0] and value[0].isdigit() else 0
        return name

    def ref(self, fkey, uid):
        return f'{fkey}.{self.uidvalidity or 0}.{uid}'

    def open_id(self, message_id, readonly=True):
        """Select the folder of a message id; its uid. A stale id (the folder was rebuilt) is not found."""
        m = MSG_ID.match(str(message_id or ''))
        if not m or not self.select(m[1], readonly=readonly):
            raise MailError(404, 'not_found', 'That message is not here any more. Reload.', source=SOURCE_ID)
        if int(m[2]) != (self.uidvalidity or 0):
            raise MailError(404, 'not_found', 'That message is not here any more. Reload.', source=SOURCE_ID)
        return m[1], m[3]

    def raw(self, uid):
        """(the message's bytes, the server's arrival time as ISO, for mail without a Date header)."""
        data = _ok(self.conn.uid('FETCH', uid, '(INTERNALDATE BODY.PEEK[])'), 'open that message')
        for meta, lit in _fetched(data):
            if lit is not None:
                return lit[:MAX_FETCH], _internal(meta)
        raise MailError(404, 'not_found', 'That message is not here any more. Reload.', source=SOURCE_ID)


def _remove(s, uid):
    """Delete one message from the selected folder. Only that uid is expunged (UIDPLUS); never a plain EXPUNGE, which
    would also wipe mail the owner's other apps flagged \\Deleted. Without UIDPLUS it stays flagged (Mail hides it)."""
    _ok(s.conn.uid('STORE', uid, '+FLAGS', '(\\Deleted)'), 'remove the old copy')
    if 'UIDPLUS' in (getattr(s.conn, 'capabilities', ()) or ()):
        s.conn.uid('EXPUNGE', uid)


def _parts(msg):
    """Non-body parts of a message: [(part number, part)], numbered in walk order (stable for mail_attachment)."""
    body_ids = set()
    for kind in (('plain',), ('html',)):
        b = msg.get_body(preferencelist=kind)
        if b is not None and b.get_content_disposition() != 'attachment':
            body_ids.add(id(b))
    out, n = [], 0
    for part in msg.walk():
        if part.is_multipart():
            continue
        n += 1
        if id(part) in body_ids:
            continue
        out.append((str(n), part))
    return out


def _file(part_no, part):
    data = part.get_payload(decode=True) or b''
    cid = (part.get('Content-ID') or '').strip().strip('<>') or None
    return {'name': part.get_filename() or ('image' if part.get_content_maintype() == 'image' else 'file'),
            'mime': part.get_content_type(), 'size': len(data), 'part': part_no, 'content_id': cid,
            'inline': part.get_content_disposition() != 'attachment' and bool(cid)}


def _text(part):
    try:
        return part.get_content() if part is not None else ''
    except (LookupError, ValueError, AssertionError):
        payload = part.get_payload(decode=True) or b''
        return payload.decode('utf-8', 'replace')


class ImapSource(Source):
    """Mail's own source for IMAP accounts: the contract tools, answered over IMAP."""

    TOOLS = ['mail_search', 'mail_get', 'mail_update', 'mail_draft', 'mail_attachment']

    # What each tool needs from an agent: the same levels the source apps keep for theirs (wizard-os#2076).
    NEEDS = {'mail_search': 'read_only', 'mail_get': 'read_only', 'mail_update': 'draft_only', 'mail_draft': 'draft_only'}

    def __init__(self, accounts, connector=connect, access=None):
        self.id, self.base, self.timeout, self.grants = SOURCE_ID, 'imap:', TIMEOUT, None
        self.accounts, self.connector, self.access = accounts, connector, access

    def session(self, address):
        entry = self.accounts.get(str(address or '').lower())
        if not entry:
            raise MailError(404, 'invalid_account', 'That IMAP account is not connected any more.', source=SOURCE_ID)
        return Session(entry, self.connector)

    def call(self, method, path, body=None, caller=None, timeout=None, limit=None):
        if method == 'GET' and path == '/v1/status':
            return {'accounts': [{'email': a['email'], 'label': a.get('label') or '', 'status': 'active', 'via': 'imap',
                                  'services': ['mail']} for a in self.accounts.all().values()],
                    **({'mail_access': self._level(caller)} if self.access else {}),
                    'mail_calendar': {'contract': 'wizard.mail-calendar/1', 'tools': self.TOOLS}}
        tool = path.rsplit('/', 1)[-1]
        args = body if isinstance(body, dict) else {}
        if tool == 'mail_send':
            if caller != 'owner':
                raise MailError(403, 'agent_send_refused', 'Agents can\'t send mail. Only the owner sends, from Mail.')
            raise MailError(409, 'imap_no_send', NO_SEND, source=SOURCE_ID)
        if self.access and caller != 'owner':
            have = self._level(caller)
            if RANK[have['level']] < RANK[self.NEEDS.get(tool, 'draft_only')] or tool == 'mail_attachment':
                raise MailError(403, 'agent_access_denied', f"This agent's access to mail is {have['label']}. The owner changes it in "
                                                            'Mail > Settings > Agent access.', source=SOURCE_ID)
        handler = {'mail_search': self.search, 'mail_get': self.get, 'mail_update': self.update,
                   'mail_draft': self.draft, 'mail_attachment': self.attachment}.get(tool)
        if not handler:
            raise MailError(404, 'unknown_tool', 'IMAP accounts cannot do that.', source=SOURCE_ID)
        try:
            return handler(args)
        except (imaplib.IMAP4.error, OSError, ssl.SSLError, socket.timeout):
            raise MailError(503, 'source_unavailable', 'The IMAP server stopped answering. Try again.', source=SOURCE_ID) from None

    def _level(self, caller):
        level = self.access.level(None if caller == 'owner' else caller)
        return {'level': level, 'label': LABELS[level]}

    # ----- tools -----
    def search(self, a):
        folder = a.get('folder') or 'inbox'
        limit = max(1, min(int(a.get('max') or 20), 25))
        with self.session(a.get('account')) as s:
            if not s.select(folder):
                return {'folder': folder, 'messages': [], 'next_page_token': None}
            criteria = ['UNSEEN'] if a.get('unread_only') else ['ALL']
            if folder != 'trash':
                criteria.append('UNDELETED')
            query = str(a.get('query') or '').strip()
            if query:
                raw = query.encode('utf-8')
                s.conn.literal = raw
                answer = (s.conn.uid('SEARCH', 'CHARSET', 'UTF-8', *criteria, 'TEXT') if not query.isascii()
                          else s.conn.uid('SEARCH', *criteria, 'TEXT'))
            else:
                answer = s.conn.uid('SEARCH', *criteria)
            data = _ok(answer, 'search')
            uids = sorted({int(x) for x in b' '.join(d for d in data if isinstance(d, bytes)).split() if x.isdigit()}, reverse=True)
            before = int(a['page_token']) if str(a.get('page_token') or '').isdigit() else None
            if before is not None:
                uids = [u for u in uids if u < before]
            page, more = uids[:limit], len(uids) > limit
            rows = self._summaries(s, folder, page)
        return {'folder': folder, 'messages': rows, 'next_page_token': str(page[-1]) if more and page else None,
                'account': a.get('account')}

    def _summaries(self, s, folder, uids):
        if not uids:
            return []
        fields = 'FROM TO CC SUBJECT DATE CONTENT-TYPE'
        data = _ok(s.conn.uid('FETCH', ','.join(map(str, uids)), f'(UID FLAGS INTERNALDATE BODY.PEEK[HEADER.FIELDS ({fields})])'), 'list mail')
        found = {}
        for meta, lit in _fetched(data):
            m = re.search(rb'UID (\d+)', meta)
            if not m:
                continue
            flags = (re.search(rb'FLAGS \(([^)]*)\)', meta) or [b'', b''])[1].decode('ascii', 'replace').lower().split()
            head = email.message_from_bytes(lit or b'', policy=email.policy.default)
            date = _iso(head.get('Date')) or _internal(meta)
            ref = s.ref(folder, int(m[1]))
            row = {'id': ref, 'thread_id': ref, 'from': (_people(head.get('From')) or [{'name': '', 'email': ''}])[0],
                   'to': _people(head.get('To')), 'cc': _people(head.get('Cc')), 'subject': str(head.get('Subject') or ''),
                   'date': date, 'snippet': '', 'unread': '\\seen' not in flags,
                   'labels': ['DRAFT'] if folder == 'drafts' or '\\draft' in flags else [],
                   'has_attachments': (head.get_content_type() == 'multipart/mixed')}
            if folder == 'drafts':
                row['draft_id'] = ref
            found[int(m[1])] = row
        return [found[u] for u in uids if u in found]

    def _message(self, s, message_id):
        folder, uid = s.open_id(message_id)
        raw, arrived = s.raw(uid)
        msg = email.message_from_bytes(raw, policy=email.policy.default)
        msg.wizard_arrived = arrived  # per message: this source serves many threads at once
        return folder, uid, msg

    def get(self, a):
        with self.session(a.get('account')) as s:
            folder, uid, msg = self._message(s, a.get('id'))
            arrived = getattr(msg, 'wizard_arrived', '')
        text, html = msg.get_body(preferencelist=('plain',)), msg.get_body(preferencelist=('html',))
        out = {'id': a.get('id'), 'thread_id': a.get('id'), 'from': (_people(msg.get('From')) or [{'name': '', 'email': ''}])[0],
               'to': _people(msg.get('To')), 'cc': _people(msg.get('Cc')), 'subject': str(msg.get('Subject') or ''),
               'date': _iso(msg.get('Date')) or arrived, 'body_text': _text(text) if text is not None else '',
               'attachments': [_file(n, p) for n, p in _parts(msg)]}
        if folder == 'drafts':
            out['draft_id'] = a.get('id')
            out['bcc'] = _people(msg.get('Bcc'))
        if a.get('format') == 'html':
            out['body_html'] = _text(html) if html is not None else ''
        return {'message': out, 'untrusted': 'data'}

    def attachment(self, a):
        with self.session(a.get('account')) as s:
            _, _, msg = self._message(s, a.get('id'))
        for n, part in _parts(msg):
            if n == str(a.get('part')):
                data = part.get_payload(decode=True) or b''
                info = _file(n, part)
                return {'attachment': {'name': info['name'], 'mime': info['mime'], 'size': len(data),
                                       'base64': base64.b64encode(data).decode()}}
        raise MailError(404, 'not_found', 'That file is not here any more. Reload the email.', source=SOURCE_ID)

    def update(self, a):
        with self.session(a.get('account')) as s:
            folder, uid = s.open_id(a.get('id'), readonly=False)
            if 'read' in a:
                _ok(s.conn.uid('STORE', uid, '+FLAGS' if a['read'] else '-FLAGS', '(\\Seen)'), 'mark that message')
            to = 'trash' if a.get('trashed') else 'archive' if a.get('archived') else 'inbox' if (
                a.get('trashed') is False or a.get('archived') is False) and folder != 'inbox' else None
            new_id = a.get('id')
            if to and to != folder:
                target = s.folders().get(to) or (s.make('Trash') if to == 'trash' else None)
                if not target:
                    raise MailError(409, 'no_folder', f'This mailbox has no {to.capitalize()} folder.', source=SOURCE_ID)
                new_id = self._move(s, uid, target, to)
        return {'updated': True, 'id': new_id, **{k: a[k] for k in ('read', 'archived', 'trashed') if k in a}}

    def _move(self, s, uid, target, to):
        caps = getattr(s.conn, 'capabilities', ()) or ()
        if 'MOVE' in caps:
            typ, data = s.conn.uid('MOVE', uid, _quote(target))
        else:
            typ, data = s.conn.uid('COPY', uid, _quote(target))
            if typ == 'OK':
                _remove(s, uid)
        _ok((typ, data), 'move that message')
        copied = re.search(rb'COPYUID (\d+) \S+ (\d+)', b' '.join(x for x in (data or []) if isinstance(x, bytes)))
        code, value = s.conn.response('COPYUID')
        if not copied and value and value[0]:
            copied = re.search(rb'(\d+) \S+ (\d+)', value[0] if isinstance(value[0], bytes) else str(value[0]).encode())
        return f'{to}.{int(copied[1])}.{int(copied[2])}' if copied else None

    def draft(self, a):
        address = str(a.get('account') or '').lower()
        with self.session(address) as s:
            old, kept_files = None, []
            if a.get('draft_id'):
                folder, uid, old = self._message(s, a['draft_id'])
                if folder != 'drafts':
                    raise MailError(404, 'not_found', 'Unknown draft.', source=SOURCE_ID)
                gone = set(a.get('remove_attachments') or [])
                kept_files = [p for _, p in _parts(old) if (p.get_filename() or 'file') not in gone]
            original = None
            if a.get('reply_to_id'):
                _, _, original = self._message(s, a['reply_to_id'])
            if a.get('attachments_from'):
                _, _, source_msg = self._message(s, a['attachments_from'])
                gone = set(a.get('remove_attachments') or [])
                kept_files += [p for _, p in _parts(source_msg) if p.get_filename() and p.get_filename() not in gone]
            msg = self._compose(s.entry, a, old, original, kept_files)
            s.select('drafts', readonly=False, create=True)
            name = s.folders().get('drafts') or 'Drafts'
            raw = msg.as_bytes(policy=email.policy.SMTP)
            typ, data = s.conn.append(_quote(name), '(\\Draft \\Seen)', imaplib.Time2Internaldate(time.time()), raw)
            _ok((typ, data), 'save the draft')
            s.select('drafts', readonly=False)
            new_uid = self._appended(s, data, msg['Message-ID'])
            if old is not None:
                _remove(s, MSG_ID.match(a['draft_id'])[3])
            ref = s.ref('drafts', new_uid) if new_uid else None
        files = [{'name': p.get_filename() or 'file', 'mime': p.get_content_type(), 'size': len(p.get_payload(decode=True) or b'')}
                 for p in msg.iter_attachments()]
        view = {'id': ref, 'message_id': ref, 'to': [x['email'] for x in _people(msg.get('To'))], 'subject': str(msg.get('Subject') or ''),
                'attachments': files}
        return {'draft': view, 'sent': False, 'updated': bool(a.get('draft_id'))}

    def _appended(self, s, data, message_id):
        blob = b' '.join(x for x in (data or []) if isinstance(x, bytes))
        found = re.search(rb'APPENDUID \d+ (\d+)', blob)
        if found:
            return int(found[1])
        typ, hits = s.conn.uid('SEARCH', 'HEADER', 'Message-ID', _quote(message_id))
        nums = [int(x) for x in b' '.join(h for h in hits or [] if isinstance(h, bytes)).split() if x.isdigit()] if typ == 'OK' else []
        return max(nums) if nums else None

    def _compose(self, entry, a, old, original, kept_files):
        def pick(key, header):
            if a.get(key) is not None:
                return a[key]
            if old is not None:
                if key in ('to', 'cc', 'bcc'):
                    return [p['email'] for p in _people(old.get(header))]
                if key == 'body':
                    b = old.get_body(preferencelist=('plain',))
                    return _text(b) if b is not None else ''
                return str(old.get(header) or '')
            return None
        to, cc, bcc = pick('to', 'To') or [], pick('cc', 'Cc') or [], pick('bcc', 'Bcc') or []
        subject, body = pick('subject', 'Subject'), pick('body', 'Body') or ''
        msg = EmailMessage()
        name = entry.get('label') or ''
        msg['From'] = email.utils.formataddr((name, entry['email'])) if name else entry['email']
        if original is not None:
            if not to:
                sender = _people(original.get('Reply-To')) or _people(original.get('From'))
                to = [p['email'] for p in sender if p['email']]
            if subject is None:
                was = str(original.get('Subject') or '')
                subject = was if was.lower().startswith('re:') else f'Re: {was}'.strip()
            parent = str(original.get('Message-ID') or '').strip()
            if parent:
                msg['In-Reply-To'] = parent
                msg['References'] = (str(original.get('References') or '') + ' ' + parent).strip()
        elif old is not None:
            for h in ('In-Reply-To', 'References'):
                if old.get(h):
                    msg[h] = str(old.get(h))
        if to:
            msg['To'] = ', '.join(to)
        if cc:
            msg['Cc'] = ', '.join(cc)
        if bcc:
            msg['Bcc'] = ', '.join(bcc)
        msg['Subject'] = subject or ''
        msg['Date'] = email.utils.formatdate(localtime=False)
        msg['Message-ID'] = email.utils.make_msgid(idstring=secrets.token_hex(4), domain=entry['email'].split('@', 1)[1])
        msg['X-Wizard-Mail'] = 'draft'
        msg.set_content(body)
        for p in kept_files:
            data = p.get_payload(decode=True) or b''
            main, _, sub = p.get_content_type().partition('/')
            msg.add_attachment(data, maintype=main, subtype=sub or 'octet-stream', filename=p.get_filename() or 'file')
        for f in a.get('attachments') or []:
            data = base64.b64decode(f['base64'] + '=' * (-len(f['base64']) % 4), altchars=b'-_' if ('-' in f['base64'] or '_' in f['base64']) else None)
            main, _, sub = (f.get('mime') or 'application/octet-stream').partition('/')
            msg.add_attachment(data, maintype=main, subtype=sub, filename=f['name'])
        return msg


def check(entry, connector=connect):
    """Log in once and open the Inbox: the add form's test. Raises MailError with what went wrong."""
    with Session(entry, connector) as s:
        if not s.select('inbox'):
            raise MailError(502, 'source_error', 'The IMAP server has no Inbox.', source=SOURCE_ID)
    with Session.cache_lock:
        Session.folder_cache.pop(entry['email'], None)
