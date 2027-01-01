"""One-tap mail links from the agent (wizard-mail#93, switch agent-links)."""
import json
import sys
import unittest
import urllib.parse
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_mail  # noqa: E402

ME = 'google:me@gmail.com'


def gmail_drafts(source):
    """Make a FakeSource keep drafts as Gmail does: every edit gives the draft a new message id, and the old one is gone."""
    plain = source.tool
    source.revs = {}

    def mid(did):
        return f'msg-{did}-{source.revs.get(did, 1)}'

    def view(did, full=False):
        d = source.drafts[did]
        m = {'id': mid(did), 'from': {'name': '', 'email': d['account']}, 'to': [{'name': '', 'email': x} for x in d.get('to', [])], 'cc': [],
             'subject': d.get('subject', ''), 'date': '2026-11-07T10:00:00+00:00', 'snippet': '', 'unread': False, 'labels': ['DRAFT']}
        return {**m, 'draft_id': did, 'body_text': d.get('body', ''), 'attachments': []} if full else m

    def tool(name, a):
        if name == 'mail_search' and a.get('folder') in ('drafts', 'all'):
            return {'messages': [view(d) for d in reversed(source.drafts)], 'next_page_token': None}
        if name == 'mail_get' and a['id'].startswith('msg-'):
            hit = next((d for d in source.drafts if mid(d) == a['id']), None)
            return {'message': view(hit, True)} if hit else (404, {'error': {'code': 'not_found', 'message': 'Gone.'}})
        value = plain(name, a)
        if name == 'mail_draft':
            did = value['draft']['id']
            if a.get('draft_id'):
                source.revs[did] = source.revs.get(did, 1) + 1
            value['draft']['message_id'] = mid(did)
        return value
    source.tool = tool


class LinkTests(test_mail.HttpBase):
    def setUp(self):
        super().setUp()
        gmail_drafts(self.g)

    def turn(self, on):
        status, _, _ = self.req('POST', '/api/switches', {'id': 'agent-links', 'on': on}, headers={'X-Wizard-Request': None, 'X-Wizard-Switch': '1'})
        self.assertEqual(status, 200)

    def mcp(self, method, params=None):
        return self.req('POST', '/mcp', {'jsonrpc': '2.0', 'id': 1, 'method': method, 'params': params or {}},
                        headers={'Host': f'127.0.0.1:{self.port}'}, owner=False)[1]['result']

    def tool(self, name, **args):
        r = self.mcp('tools/call', {'name': name, 'arguments': args})
        self.assertFalse(r['isError'], r)
        self.assertEqual(json.loads(r['content'][0]['text']), r['structuredContent'])
        return r['structuredContent']

    def place(self, link):
        """What Mail's page gets: Wizard's `page`, split into its decoded parts."""
        url = urllib.parse.urlsplit(link)
        q = urllib.parse.parse_qs(url.query)
        self.assertEqual((url.scheme, url.netloc, url.path, q['open']), ('', '', '/wizard-os-home/', ['wizard-mail']))
        self.assertRegex(link, r'^[\w/?=&%@.~-]+$')  # safe inside a Markdown link
        kind, _, rest = q['page'][0].partition('=')
        return [kind] + [urllib.parse.unquote(p) for p in rest.split(':')]

    def open_draft(self, link):
        kind, account, mid, *did = self.place(link)
        self.assertEqual(kind, '#draft')
        q = {'account': account, 'id': mid, **({'draft': did[0]} if did else {})}
        return self.req('GET', '/api/draft?' + urllib.parse.urlencode(q))[:2]

    def test_off_adds_nothing(self):
        self.assertEqual(self.mcp('tools/list')['tools'], test_mail.server.TOOLS)
        made = self.tool('mail_draft', account=ME, to=['anna@example.com'], subject='Hi', body='x')
        answers = [made, self.tool('mail_list', folder='drafts'), self.tool('mail_list'), self.tool('mail_read', account=ME, id='g0')]
        self.assertNotIn('link"', json.dumps(answers))
        self.assertEqual(made['next'], 'Saved in Drafts, not sent. Tell the owner it is waiting in Mail.')

    def test_every_item_gets_a_link(self):
        self.turn(True)
        made = self.tool('mail_draft', account=ME, to=['anna@example.com'], subject='Hi', body='x')
        self.assertEqual(self.place(made['draft']['link']), ['#draft', ME, 'msg-d1-1', 'd1'])
        self.assertEqual(self.place(made['folder_link']), ['#folder', 'drafts', ME])
        self.assertIn('draft.link', made['next'])
        drafts = self.tool('mail_list', folder='drafts', account=ME)
        self.assertEqual(self.place(drafts['messages'][0]['link']), ['#draft', ME, 'msg-d1-1'])
        self.assertEqual(self.place(drafts['folder_link']), ['#folder', 'drafts', ME])
        self.assertEqual(self.place(self.tool('mail_read', account=ME, id='msg-d1-1')['message']['link']), ['#draft', ME, 'msg-d1-1', 'd1'])
        inbox = self.tool('mail_list')
        self.assertEqual(self.place(inbox['folder_link']), ['#folder', 'inbox'])
        for m in inbox['messages']:
            self.assertEqual(self.place(m['link']), ['#msg', m['account'], m['id'], 'inbox'])
        self.assertEqual(self.place(self.tool('mail_read', account=ME, id='g0')['message']['link']), ['#msg', ME, 'g0', 'inbox'])
        sent = self.tool('mail_list', folder='sent', account='microsoft:me@outlook.com')
        self.assertEqual(self.place(sent['messages'][0]['link'])[3:], ['sent'])
        everything = self.tool('mail_list', folder='all', account=ME)
        self.assertNotIn('folder_link', everything)
        self.assertEqual(self.place(everything['messages'][0]['link'])[0], '#draft')
        for account, mid, labels, folder in ((ME, 'x', ['SENT'], 'sent'), (ME, 'x', ['STARRED'], 'archive'), (ME, 'x', ['INBOX', 'SENT'], 'inbox'),
                                             ('imap:me@example.com', 'trash.1.2', [], 'trash'), ('microsoft:me@outlook.com', 'x', ['Blue'], 'inbox')):
            link = test_mail.server.message_link({'account': account, 'id': mid, 'labels': labels}, 'all')
            self.assertEqual(self.place(link), ['#msg', account, mid, folder])
        described = {t['name']: t['description'] for t in self.mcp('tools/list')['tools']}
        self.assertTrue(all('Markdown link' in described[n] for n in ('mail_list', 'mail_read', 'mail_draft')))
        self.turn(False)  # the cached list never kept a link
        self.assertNotIn('link"', json.dumps(self.tool('mail_list')))

    def test_a_draft_link_survives_edits_and_ends_with_the_draft(self):
        self.turn(True)
        link = self.tool('mail_draft', account=ME, to=['anna@example.com'], subject='One', body='x')['draft']['link']
        listed = self.tool('mail_list', folder='drafts', account=ME)['messages'][0]['link']
        self.assertEqual(self.open_draft(link)[1]['message']['subject'], 'One')
        self.assertEqual(self.req('POST', '/api/draft', {'account': ME, 'draft_id': 'd1', 'subject': 'Two'})[0], 200)
        self.tool('mail_draft', account=ME, draft_id='d1', subject='Three')
        for each in (link, listed):
            status, v = self.open_draft(each)
            self.assertEqual((status, v['message']['subject'], v['message']['draft_id']), (200, 'Three', 'd1'))
        # Edited in Gmail itself, where Mail did not see it.
        self.g.drafts['d1']['subject'], self.g.revs['d1'] = 'Four', 9
        self.assertEqual(self.open_draft(link)[1]['message']['subject'], 'Four')
        self.assertEqual(self.req('POST', '/api/send', {'account': ME, 'draft_id': 'd1'})[0], 200)
        status, v = self.open_draft(link)
        self.assertEqual((status, v['error']['code']), (404, 'draft_gone'))

    def test_draft_lookup_is_owner_only_and_checked(self):
        self.assertEqual(self.req('GET', f'/api/draft?account={ME}&id=x', owner=False)[0], 401)
        self.assertEqual(self.req('GET', f'/api/draft?account={ME}')[0], 400)
        self.assertEqual(self.req('GET', f'/api/draft?account={ME}&id=x&draft=%3Cb%3E')[0], 400)
        self.g.fail = (503, {'error': {'code': 'source_unavailable', 'message': 'Later.'}})  # never mistaken for "sent or deleted"
        self.assertEqual(self.req('GET', f'/api/draft?account={ME}&id=x&draft=d1')[1]['error']['code'], 'source_unavailable')


if __name__ == '__main__':
    unittest.main()
