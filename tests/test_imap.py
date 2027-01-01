"""IMAP accounts (wizard-mail#75; on for everyone since 0.21.0): Mail's own IMAP source, its owner routes and its limits.
A fake imaplib session stands in for the server; the real flow was tried against a TLS IMAP server too."""
import base64
import email
import email.policy
import http.client
import json
import os
import re
import sys
import tempfile
import threading
import unittest
from email.message import EmailMessage
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'app'))
import imap  # noqa: E402
import server  # noqa: E402
import sources  # noqa: E402
import store as store_mod  # noqa: E402


class FakeImap:
    """The subset of imaplib.IMAP4 that imap.py uses, over in-memory folders. Shared between sessions via `world`."""

    def __init__(self, world, entry):
        self.world, self.entry = world, entry
        self.capabilities = world.get('caps', ('IMAP4REV1', 'UIDPLUS', 'MOVE'))
        self.literal, self.selected, self.codes = None, None, {}

    def login(self, user, password):
        if (user, password) != (self.world['user'], self.world['password']):
            raise imap.imaplib.IMAP4.error('AUTHENTICATIONFAILED')
        return 'OK', [b'ok']

    def logout(self):
        self.world['logouts'] += 1

    def list(self):
        return 'OK', [b'(\\HasNoChildren) "/" "INBOX"'] + [
            f'(\\HasNoChildren {flag}) "/" "{name}"'.encode() for name, flag in self.world['special'].items()]

    def create(self, name):
        self.world['folders'].setdefault(name.strip('"'), {})
        return 'OK', [b'created']

    def select(self, name, readonly=False):
        name = name.strip('"')
        if name not in self.world['folders']:
            return 'NO', [b'no such folder']
        self.selected = name
        self.codes = {'UIDVALIDITY': [str(self.world['validity']).encode()]}
        return 'OK', [str(len(self.world['folders'][name])).encode()]

    def response(self, code):
        return code, self.codes.pop(code, [None])

    def _box(self):
        return self.world['folders'][self.selected]

    def uid(self, command, *args):
        box = self._box()
        if command == 'SEARCH':
            literal, self.literal = self.literal, None
            words = [a for a in args if a not in ('CHARSET', 'UTF-8')]
            if words[:1] == ['HEADER']:
                return 'OK', [' '.join(str(u) for u, m in box.items() if words[2].strip('"') in m['raw'].decode()).encode()]
            hits = []
            for uid, m in box.items():
                if 'UNSEEN' in words and '\\Seen' in m['flags']:
                    continue
                if 'UNDELETED' in words and '\\Deleted' in m['flags']:
                    continue
                if 'TEXT' in words and literal.decode().lower() not in m['raw'].decode('utf-8', 'replace').lower():
                    continue
                hits.append(str(uid))
            return 'OK', [' '.join(hits).encode()]
        if command == 'FETCH':
            uids = [int(x) for x in args[0].split(',')]
            out = []
            for i, uid in enumerate(uids):
                m = box.get(uid)
                if not m:
                    continue
                flags = ' '.join(sorted(m['flags']))
                if 'HEADER.FIELDS' in args[1]:
                    head = m['raw'].split(b'\r\n\r\n', 1)[0] + b'\r\n\r\n'
                    out += [(f'{i + 1} (UID {uid} FLAGS ({flags}) INTERNALDATE "22-Dec-2026 10:00:00 +0000" BODY[HEADER] {{{len(head)}}}'.encode(), head), b')']
                else:
                    out += [(f'{i + 1} (INTERNALDATE "22-Dec-2026 10:00:00 +0000" BODY[] {{{len(m["raw"])}}}'.encode(), m['raw']), f' UID {uid})'.encode()]
            return 'OK', out
        if command == 'STORE':
            m = box[int(args[0])]
            flags = set(re.findall(r'\\\w+', args[2]))
            m['flags'] = m['flags'] | flags if args[1] == '+FLAGS' else m['flags'] - flags
            return 'OK', [b'stored']
        if command == 'EXPUNGE':
            assert 'UIDPLUS' in self.capabilities
            for uid in [int(u) for u in args[0].split(',')]:
                if uid in box and '\\Deleted' in box[uid]['flags']:
                    del box[uid]
            return 'OK', []
        if command in ('MOVE', 'COPY'):
            target = self.world['folders'][args[1].strip('"')]
            m = box[int(args[0])]
            new = max(target, default=0) + 1
            target[new] = {**m, 'flags': set(m['flags'])}
            if command == 'MOVE':
                del box[int(args[0])]
            self.codes['COPYUID'] = [f'{self.world["validity"]} {args[0]} {new}'.encode()]
            return 'OK', [b'done']
        raise AssertionError(command)

    def expunge(self):
        raise AssertionError('a plain EXPUNGE would wipe mail other apps flagged \\Deleted')

    def append(self, name, flags, date, raw):
        box = self.world['folders'][name.strip('"')]
        new = max(box, default=0) + 1
        box[new] = {'raw': raw, 'flags': set(re.findall(r'\\\w+', flags))}
        return 'OK', [f'[APPENDUID {self.world["validity"]} {new}] APPEND completed'.encode()]


def mail(frm, subject, body, html=None, files=(), msgid=None):
    m = EmailMessage()
    m['From'], m['To'], m['Subject'] = frm, 'me@example.org', subject
    m['Date'] = 'Tue, 22 Dec 2026 09:00:00 +0000'
    if msgid:
        m['Message-ID'] = msgid
    m.set_content(body)
    if html:
        m.add_alternative(html, subtype='html')
    for name, data in files:
        m.add_attachment(data, maintype='application', subtype='pdf', filename=name)
    return {'raw': m.as_bytes(policy=email.policy.SMTP), 'flags': set()}


class Base(unittest.TestCase):
    def setUp(self):
        imap.Session.folder_cache.clear()
        self.world = {'user': 'me@example.org', 'password': 'secret-pw', 'validity': 7, 'logouts': 0,
                      'special': {'Drafts': '\\Drafts', 'Trash': '\\Trash', 'Archive': '\\Archive'},
                      'folders': {'INBOX': {
                          1: mail('Anna <anna@example.com>', 'Lunch on Friday', 'Bring the receipts.', '<p>Bring the <b>receipts</b>.</p>', msgid='<lunch@example.com>'),
                          2: mail('Bob <bob@example.com>', 'Invoice 2291', 'Attached.', files=[('invoice.pdf', b'%PDF-1')]),
                          3: mail('Café <hi@cafe.example>', 'Neue Öffnungszeiten', 'Wir öffnen um 7.')},
                          'Drafts': {}, 'Trash': {}, 'Archive': {}}}
        self.data = tempfile.mkdtemp()
        self.accounts = imap.Accounts(self.data)
        self.entry = imap.clean({'email': 'Me@Example.org', 'host': 'imap.example.org', 'password': 'secret-pw'})
        self.accounts.put(self.entry)
        self.src = imap.ImapSource(self.accounts, connector=self.connector)

    def connector(self, entry):
        conn = FakeImap(self.world, entry)
        try:
            conn.login(entry['username'], entry['password'])
        except imap.imaplib.IMAP4.error:
            raise sources.MailError(409, 'imap_login_failed', 'refused') from None
        return conn

    def tool(self, name, caller='owner', **args):
        return self.src.tool(name, {'account': 'me@example.org', **args}, caller)


class ImapSourceTests(Base):
    def test_accounts_kept_private_on_the_box(self):
        path = Path(self.data) / 'imap' / 'accounts.json'
        self.assertEqual(oct(path.stat().st_mode & 0o777), '0o600')
        self.assertEqual(self.entry['username'], 'me@example.org')  # defaults to the address
        self.assertNotIn('password', imap.public(self.entry))
        status = self.src.call('GET', '/v1/status')
        self.assertEqual(status['accounts'], [{'email': 'me@example.org', 'label': '', 'status': 'active', 'via': 'imap', 'services': ['mail']}])
        self.assertNotIn('secret-pw', json.dumps(status))

    def test_clean_refuses_bad_fields(self):
        for bad in ({'email': 'x', 'host': 'imap.a.b', 'password': 'p'}, {'email': 'a@b.cd', 'host': 'bad host', 'password': 'p'},
                    {'email': 'a@b.cd', 'host': 'imap.b.cd', 'password': ''}, {'email': 'a@b.cd', 'host': 'imap.b.cd', 'password': 'p', 'port': 70000},
                    {'email': 'a@b.cd', 'host': 'imap.b.cd', 'password': 'p', 'security': 'none'}):
            with self.assertRaises(sources.MailError):
                imap.clean(bad)
        self.assertEqual(imap.clean({'email': 'a@b.cd', 'host': 'imap.b.cd', 'password': 'p', 'security': 'starttls'})['port'], 143)

    def test_inbox_lists_newest_first_and_pages(self):
        first = self.tool('mail_search', folder='inbox', max=2)
        self.assertEqual([m['subject'] for m in first['messages']], ['Neue Öffnungszeiten', 'Invoice 2291'])
        self.assertEqual(first['messages'][0]['from'], {'name': 'Café', 'email': 'hi@cafe.example'})
        self.assertTrue(first['messages'][1]['has_attachments'] and first['messages'][1]['unread'])
        self.assertEqual(first['messages'][0]['date'], '2026-12-22T09:00:00+00:00')
        rest = self.tool('mail_search', folder='inbox', max=2, page_token=first['next_page_token'])
        self.assertEqual(([m['subject'] for m in rest['messages']], rest['next_page_token']), (['Lunch on Friday'], None))
        self.assertTrue(all(re.fullmatch(r'inbox\.7\.\d+', m['id']) and sources.ID.fullmatch(m['id']) for m in first['messages']))

    def test_search_runs_on_the_server(self):
        self.assertEqual([m['subject'] for m in self.tool('mail_search', folder='inbox', max=20, query='receipts')['messages']], ['Lunch on Friday'])
        self.assertEqual([m['subject'] for m in self.tool('mail_search', folder='inbox', max=20, query='öffnen')['messages']], ['Neue Öffnungszeiten'])
        self.tool('mail_update', id='inbox.7.3', read=True)
        self.assertEqual(len(self.tool('mail_search', folder='inbox', max=20, unread_only=True)['messages']), 2)
        self.assertEqual(self.tool('mail_search', folder='sent', max=20)['messages'], [])  # no Sent folder: empty, not an error

    def test_read_message_and_its_file(self):
        msg = self.tool('mail_get', id='inbox.7.1', format='html')['message']
        self.assertEqual((msg['subject'], msg['body_text'].strip()), ('Lunch on Friday', 'Bring the receipts.'))
        self.assertIn('<b>receipts</b>', msg['body_html'])
        inv = self.tool('mail_get', id='inbox.7.2')['message']
        self.assertEqual([(a['name'], a['size']) for a in inv['attachments']], [('invoice.pdf', 6)])
        got = self.tool('mail_attachment', id='inbox.7.2', part=inv['attachments'][0]['part'])['attachment']
        self.assertEqual(base64.b64decode(got['base64']), b'%PDF-1')
        self.world['validity'] = 8   # the folder was rebuilt: old ids are gone, never another message
        with self.assertRaises(sources.MailError) as gone:
            self.tool('mail_get', id='inbox.7.1')
        self.assertEqual(gone.exception.status, 404)

    def test_archive_trash_and_back(self):
        out = self.tool('mail_update', id='inbox.7.2', archived=True)
        self.assertEqual(out['id'], 'archive.7.1')
        self.assertNotIn(2, self.world['folders']['INBOX'])
        back = self.tool('mail_update', id=out['id'], archived=False)
        self.assertTrue(back['id'].startswith('inbox.7.'))
        self.assertTrue(self.tool('mail_update', id='inbox.7.1', trashed=True)['id'].startswith('trash.'))

    def test_only_its_own_message_is_ever_expunged(self):
        # Another mail app flagged one message \\Deleted in Inbox and one in Drafts: Mail's moves and edits leave them.
        self.world['folders']['INBOX'][1]['flags'].add('\\Deleted')
        self.world['folders']['Drafts'][9] = {**mail('me@example.org', 'Other app draft', 'x'), 'flags': {'\\Draft', '\\Deleted'}}
        for caps in (('IMAP4REV1', 'UIDPLUS'), ('IMAP4REV1',)):   # no MOVE: COPY + remove, with and without UIDPLUS
            self.world['caps'] = caps
            uid = max(self.world['folders']['INBOX'])
            self.tool('mail_update', id=f'inbox.7.{uid}', archived=True)
            self.assertIn(1, self.world['folders']['INBOX'])
            gone = self.world['folders']['INBOX'].get(uid)
            self.assertTrue(gone is None if 'UIDPLUS' in caps else '\\Deleted' in gone['flags'])
            d = self.tool('mail_draft', to=['zoe@example.com'], subject='Hi', body='1')
            self.tool('mail_draft', draft_id=d['draft']['id'], body='2')
            self.assertIn(9, self.world['folders']['Drafts'])
        listed = [m['subject'] for m in self.tool('mail_search', folder='drafts', max=20)['messages']]
        self.assertNotIn('Other app draft', listed)   # flagged \\Deleted: hidden, as in other mail apps
        self.assertEqual(listed, ['Hi', 'Hi'])   # one per round; the edited-away copy is gone or hidden

    def test_a_mailbox_without_trash_gets_one(self):
        del self.world['special']['Trash'], self.world['folders']['Trash']
        d = self.tool('mail_draft', to=['zoe@example.com'], subject='Hi', body='1')
        self.tool('mail_update', id=d['draft']['id'], trashed=True)
        self.assertEqual((len(self.world['folders']['Drafts']), len(self.world['folders']['Trash'])), (0, 1))

    def test_capabilities_are_read_again_after_login(self):
        class Conn:
            capabilities = ('IMAP4REV1', 'AUTH=PLAIN')

            def capability(self):
                return 'OK', [b'IMAP4rev1 UIDPLUS MOVE']
        conn = Conn()
        imap.refresh_capabilities(conn)
        self.assertEqual(conn.capabilities, ('IMAP4REV1', 'UIDPLUS', 'MOVE'))
        conn.capability = lambda: ('NO', [None])
        imap.refresh_capabilities(conn)
        self.assertEqual(conn.capabilities, ('IMAP4REV1', 'UIDPLUS', 'MOVE'))

    def test_reply_draft_goes_to_the_mailbox_drafts_folder(self):
        d = self.tool('mail_draft', caller='agent:main', reply_to_id='inbox.7.1', body='Yes, noon.')
        self.assertEqual((d['draft']['to'], d['draft']['subject'], d['sent']), (['anna@example.com'], 'Re: Lunch on Friday', False))
        saved = self.world['folders']['Drafts'][1]
        self.assertEqual(saved['flags'], {'\\Draft', '\\Seen'})
        msg = email.message_from_bytes(saved['raw'], policy=email.policy.default)
        self.assertEqual((msg['In-Reply-To'], msg['From']), ('<lunch@example.com>', 'me@example.org'))
        listed = self.tool('mail_search', folder='drafts', max=20)['messages']
        self.assertEqual((listed[0]['draft_id'], listed[0]['labels']), (d['draft']['id'], ['DRAFT']))
        # Change it in place: one draft stays, fields left out keep their value, files can be added and removed.
        files = [{'name': 'a.txt', 'mime': 'text/plain', 'base64': base64.b64encode(b'hello').decode()}]
        d2 = self.tool('mail_draft', draft_id=d['draft']['id'], body='Yes, noon. See you!', attachments=files)
        self.assertEqual((d2['updated'], d2['draft']['attachments']), (True, [{'name': 'a.txt', 'mime': 'text/plain', 'size': 5}]))
        self.assertEqual(len(self.world['folders']['Drafts']), 1)
        again = self.tool('mail_get', id=d2['draft']['id'])['message']
        self.assertEqual((again['body_text'].strip(), again['subject'], again['draft_id']), ('Yes, noon. See you!', 'Re: Lunch on Friday', d2['draft']['id']))
        d3 = self.tool('mail_draft', draft_id=d2['draft']['id'], remove_attachments=['a.txt'])
        self.assertEqual(d3['draft']['attachments'], [])

    def test_new_draft_creates_drafts_folder_when_missing(self):
        del self.world['folders']['Drafts'], self.world['special']['Drafts']
        d = self.tool('mail_draft', to=['zoe@example.com'], subject='Hi', body='Hello')
        self.assertIn('Drafts', self.world['folders'])
        self.assertTrue(d['draft']['id'].startswith('drafts.'))

    def test_nobody_sends_from_imap_and_agents_never(self):
        with self.assertRaises(sources.MailError) as owner:
            self.tool('mail_send', draft_id='drafts.7.1')
        self.assertEqual(owner.exception.code, 'imap_no_send')
        self.assertIn('saved in its Drafts folder', owner.exception.message)
        with self.assertRaises(sources.MailError) as agent:
            self.tool('mail_send', caller='agent:main', draft_id='drafts.7.1')
        self.assertEqual((agent.exception.status, agent.exception.code), (403, 'agent_send_refused'))

    def test_the_source_is_always_listed(self):
        box = sources.Mailbox({}, connected_on=lambda: False)
        box.sources['imap'] = self.src
        self.assertEqual([s['id'] for s in box.accounts()['sources']], ['imap'])
        self.assertEqual([m['subject'] for m in box.list('imap:me@example.org', caller=sources.OWNER)['messages']][:1], ['Neue Öffnungszeiten'])
        self.assertNotIn('imap', sources.parse_sources('imap=http://evil.example'))

    def test_all_inboxes_keeps_the_store_and_merges_imap(self):
        class Google(sources.Source):
            def __init__(self):
                super().__init__('google', 'http://127.0.0.1:9')

            def call(self, method, path, body=None, caller=None, timeout=None, limit=None):
                if path == '/v1/status':
                    return {'accounts': [{'email': 'g@gmail.com', 'status': 'active', 'services': ['gmail']}]}
                raise AssertionError('the store answers Google lists, never the provider: ' + path)

        class View:
            asked = []

            def list(self, keys, folder, position, limit, unread):
                self.asked.append(keys)
                return [('google:g@gmail.com', {'id': 'g1', 'subject': 'From the store', 'date': '2026-12-22T10:00:00+00:00'})], 1

            def nudge(self):
                pass
        box = sources.Mailbox({'google': Google()}, connected_on=lambda: False)
        box.sources['imap'] = self.src
        box.store_view = View()
        page = box.list('all', caller=sources.OWNER, limit=2)
        self.assertEqual(View.asked, [['google:g@gmail.com']])   # IMAP keys never go to the store
        self.assertTrue(page['store'])
        self.assertEqual([m['subject'] for m in page['messages']], ['From the store', 'Neue Öffnungszeiten', 'Invoice 2291'])
        self.assertEqual(set(sources._cursor_in(page['cursor'])), {sources.STORE_CURSOR, 'imap:me@example.org'})
        nxt = box.list('all', cursor=page['cursor'], caller=sources.OWNER, limit=2)
        self.assertEqual([m['subject'] for m in nxt['messages']], ['From the store', 'Lunch on Friday'])
        # The store's pages ran out first: the IMAP account goes on alone, straight from its server.
        only = sources._cursor_out({'imap:me@example.org': '2'})
        self.assertEqual([m['subject'] for m in box.list('all', cursor=only, caller=sources.OWNER)['messages']], ['Lunch on Friday'])

    def test_store_sync_leaves_imap_accounts_alone(self):
        box = sources.Mailbox({}, connected_on=lambda: False)
        box.sources['imap'] = self.src

        class Ready:
            def ready(self):
                return True
        sync = store_mod.Sync(box, Ready(), tempfile.mkdtemp())
        sync.check()
        self.assertEqual(self.world['logouts'], 0)   # never opened the mailbox


class ImapRouteTests(Base):
    HOST = 'box.tail.ts.net:8444'

    def setUp(self):
        super().setUp()
        config = server.Config({'PORT': '0', 'WIZARD_TRUSTED_HOSTS': 'box.tail.ts.net', 'WIZARD_OWNER_LOGINS': 'owner@example.com',
                                'MAIL_SOURCES': 'google=http://127.0.0.1:9', 'MAIL_DATA': self.data, 'WIZARD_GRANTS_FILE': ''})
        self.srv, self.app = server.serve(config)
        self.app.mailbox.sources['imap'].connector = self.connector
        self.port = self.srv.server_address[1]
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()

    def tearDown(self):
        self.srv.shutdown()

    def req(self, method, path, body=None, headers=None):
        h = {'Host': self.HOST, 'Tailscale-User-Login': 'owner@example.com', 'X-Wizard-Request': 'mail', 'Sec-Fetch-Site': 'same-origin'}
        if method == 'POST':
            h['Origin'] = 'https://' + self.HOST
        h.update(headers or {})
        raw = json.dumps(body).encode() if body is not None else None
        if raw:
            h['Content-Type'] = 'application/json'
        conn = http.client.HTTPConnection('127.0.0.1', self.port, timeout=10)
        conn.request(method, path, raw, {k: v for k, v in h.items() if v is not None})
        r = conn.getresponse()
        out = r.status, json.loads(r.read() or b'{}')
        conn.close()
        return out

    def test_imap_source_is_listed_with_no_switch(self):
        # wizard-mail#75: IMAP accounts ship on for everyone; there is no imap-accounts switch any more.
        self.assertIn('imap', [s['id'] for s in self.req('GET', '/api/accounts')[1]['sources']])
        self.assertEqual(self.req('GET', '/api/imap')[0], 200)

    def test_add_list_use_remove(self):
        self.accounts.remove('me@example.org')
        status, out = self.req('POST', '/api/imap/add', {'email': 'me@example.org', 'host': 'imap.example.org', 'password': 'wrong'})
        self.assertEqual((status, out['error']['code']), (409, 'imap_login_failed'))
        self.assertEqual(self.accounts.all(), {})   # a refused login saves nothing
        status, out = self.req('POST', '/api/imap/add', {'email': 'me@example.org', 'host': 'imap.example.org', 'password': 'secret-pw', 'label': 'Me'})
        self.assertEqual((status, out['key']), (200, 'imap:me@example.org'))
        status, listed = self.req('GET', '/api/imap')
        self.assertEqual([a['host'] for a in listed['accounts']], ['imap.example.org'])
        self.assertNotIn('secret-pw', json.dumps(listed) + json.dumps(self.req('GET', '/api/accounts')[1]))
        page = self.req('GET', '/api/messages?account=imap:me@example.org&q=receipts')[1]
        self.assertEqual([m['subject'] for m in page['messages']], ['Lunch on Friday'])
        status, d = self.req('POST', '/api/draft', {'account': 'imap:me@example.org', 'to': ['zoe@example.com'], 'subject': 'Hi', 'body': 'x'})
        self.assertEqual(status, 200)
        status, sent = self.req('POST', '/api/send', {'account': 'imap:me@example.org', 'draft_id': d['draft']['id']})
        self.assertEqual((status, sent['error']['code']), (409, 'imap_no_send'))
        self.assertEqual(self.req('POST', '/api/imap/remove', {'email': 'me@example.org'})[0], 200)
        self.assertFalse(self.accounts.all())

    def test_agents_draft_but_never_send_or_add(self):
        out = server.rpc(self.app, {'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call', 'params': {
            'name': 'mail_draft', 'arguments': {'account': 'imap:me@example.org', 'reply_to_id': 'inbox.7.1', 'body': 'ok'}}}, 'agent:main')
        self.assertFalse(out['result']['isError'])
        self.assertEqual(len(self.world['folders']['Drafts']), 1)
        with self.assertRaises(sources.MailError):
            self.app.mailbox.send('imap:me@example.org', 'drafts.7.1', 'agent:main')
        # It may discard the draft it wrote (wizard-os#2015), also when the owner's edit gave it a new id; only that one.
        mine = self.req('POST', '/api/draft', {'account': 'imap:me@example.org', 'to': ['zoe@example.com'], 'subject': 'Mine', 'body': 'x'})[1]['draft']
        made = out['result']['structuredContent']['draft']
        now = self.req('POST', '/api/draft', {'account': 'imap:me@example.org', 'draft_id': made['id'], 'body': 'ok!'})[1]['draft']
        now = self.req('POST', '/api/draft', {'account': 'imap:me@example.org', 'draft_id': now['id'], 'body': 'ok!!'})[1]['draft']
        self.assertNotEqual(now['id'], made['id'])
        box = server.App(self.app.config).mailbox   # after a restart
        box.sources['imap'] = self.app.mailbox.sources['imap']
        with self.assertRaises(sources.MailError):
            box.delete_draft('imap:me@example.org', mine['id'], 'agent:main')
        box.delete_draft('imap:me@example.org', made['id'], 'agent:main')   # the id the agent got
        self.assertEqual(box.written.rows, {})
        left = box.list('imap:me@example.org', 'drafts')['messages']
        self.assertEqual([m['subject'] for m in left], ['Mine'])
        self.assertEqual(len(self.world['folders']['Trash']), 1)
        names = [t['name'] for t in server.TOOLS]
        self.assertFalse([n for n in names if 'imap' in n or 'send' in n])


if __name__ == '__main__':
    unittest.main()
