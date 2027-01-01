"""An agent discards the drafts it wrote, and only those (wizard-os#2015)."""
import json
import tempfile
import unittest
from pathlib import Path

import test_mail
import test_imap
from test_links import gmail_drafts
from test_mail import server, sources

ME = 'google:me@gmail.com'


def like_gmail(source):
    """gmail_drafts, plus Trash: a trashed draft leaves Drafts and its message carries TRASH."""
    gmail_drafts(source)
    drafts, source.trash = source.tool, {}

    def tool(name, a):
        if name == 'mail_get' and a['id'] in source.trash:
            return {'message': source.trash[a['id']]}
        if name == 'mail_update' and a.get('trashed'):
            hit = drafts('mail_get', {**a, 'id': a['id']})
            if isinstance(hit, tuple):
                return hit
            source.trash[a['id']] = {**hit['message'], 'labels': ['DRAFT', 'TRASH']}
            source.drafts.pop(hit['message']['draft_id'])
            return {'updated': True, 'id': a['id'], 'trashed': True}
        return drafts(name, a)
    source.tool = tool


class DeleteDraftTests(test_mail.HttpBase):
    def setUp(self):
        super().setUp()
        like_gmail(self.g)

    def call(self, name, agent=None, **args):
        r = self.req('POST', '/mcp', {'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call', 'params': {'name': name, 'arguments': args}},
                     headers={'Host': f'127.0.0.1:{self.port}', 'X-Wizard-Agent': agent}, owner=False)[1]['result']
        return r['structuredContent'] if not r['isError'] else r['structuredContent']['error']['code']

    def write(self, subject='Hi', **more):
        return self.call('mail_draft', account=ME, to=['anna@example.com'], subject=subject, body='x', **more)['draft']

    def subjects(self):
        return [m['subject'] for m in self.call('mail_list', account=ME, folder='drafts')['messages']]

    def test_discards_its_own_draft_to_trash(self):
        keep, old = self.write('Keep'), self.write('Old')
        gone = self.call('mail_delete_draft', account=ME, draft_id=old['id'])
        self.assertEqual((gone['discarded'], gone['subject']), (True, 'Old'))
        self.assertEqual(self.subjects(), ['Keep'])
        self.assertEqual([m['subject'] for m in self.g.trash.values()], ['Old'])  # Trash, not gone for good
        self.assertEqual(self.g.sent, [])
        self.assertEqual({c[3] for c in self.g.calls if c[0] == 'POST'}, {'main'})  # the owner's agent level applies
        self.assertEqual(set(self.g.grants_seen), {None})
        self.assertEqual(self.call('mail_delete_draft', account=ME, draft_id=old['id']), 'not_your_draft')
        self.assertEqual(self.call('mail_delete_draft', account=ME, draft_id=keep['message_id'])['discarded'], True)

    def test_after_edits_by_agent_and_owner(self):
        d = self.write()
        self.call('mail_draft', account=ME, draft_id=d['id'], subject='Two')
        self.assertEqual(self.req('POST', '/api/draft', {'account': ME, 'draft_id': d['id'], 'subject': 'Three'})[0], 200)
        self.assertEqual(self.call('mail_delete_draft', account=ME, draft_id=d['id'])['subject'], 'Three')
        self.assertEqual(self.subjects(), [])

    def test_after_a_restart_and_an_edit_in_gmail(self):
        d = self.write()
        self.g.tool('mail_draft', {'account': 'me@gmail.com', 'draft_id': d['id'], 'subject': 'In Gmail'})
        box = server.App(self.app.config).mailbox
        self.assertEqual(box.delete_draft(ME, d['id'], sources.agent(None))['subject'], 'In Gmail')
        self.assertEqual(self.subjects(), [])

    def test_not_the_owners_nor_another_agents(self):
        mine = self.req('POST', '/api/draft', {'account': ME, 'to': ['a@example.com'], 'subject': 'Mine', 'body': 'x'})[1]['draft']
        self.assertEqual(self.call('mail_delete_draft', account=ME, draft_id=mine['id']), 'not_your_draft')
        self.call('mail_draft', account=ME, draft_id=mine['id'], subject='Mine, edited by the agent')
        self.assertEqual(self.call('mail_delete_draft', account=ME, draft_id=mine['id']), 'not_your_draft')  # an edit does not make it his
        other = self.write('Other')
        self.assertEqual(self.call('mail_delete_draft', agent='helper', account=ME, draft_id=other['id']), 'not_your_draft')
        self.assertEqual(self.call('mail_delete_draft', account=ME, draft_id='g0'), 'not_your_draft')  # an email in the inbox
        self.assertEqual(self.call('mail_delete_draft', account=ME), 'invalid_arguments')
        self.assertEqual(len(self.subjects()), 2)

    def test_sent_mail_stays(self):
        d = self.write()
        self.assertEqual(self.req('POST', '/api/send', {'account': ME, 'draft_id': d['id']})[0], 200)
        self.assertEqual(self.call('mail_delete_draft', account=ME, draft_id=d['id']), 'draft_gone')
        self.assertFalse([c for c in self.g.calls if c[1] == 'mail_update'])

    def test_refused_by_the_owners_agent_level(self):
        d, plain = self.write(), self.g.tool
        self.g.tool = lambda name, a: (403, {'error': {'code': 'agent_access_denied', 'message': 'Read-only.'}}) if name == 'mail_update' else plain(name, a)
        self.assertEqual(self.call('mail_delete_draft', account=ME, draft_id=d['id']), 'agent_access_denied')
        self.g.tool = plain
        self.assertTrue(self.call('mail_delete_draft', account=ME, draft_id=d['id'])['discarded'])  # still the agent's

    def test_unreadable_record_refuses(self):
        for text in ('{', '[]', '{"a": 1}', '{"a": {"d": 5}}'):
            path = Path(tempfile.mkdtemp()) / 'agent-drafts.json'
            path.write_text(text)
            written = sources.WrittenDrafts(path)
            self.assertIsNone(written.find('a', 'd'))
            written.add('a', 'd', 'agent:main', 'm')
            self.assertEqual(json.loads(path.read_text()), {'a': {'d': ['agent:main', 'm']}})


if __name__ == '__main__':
    unittest.main()
