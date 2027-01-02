"""Agents reach Mail only with the gateway's key, and each has its own level at every source (wizard-os#2076)."""
import json
import sys
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_mail  # noqa: E402

ME = 'google:me@gmail.com'
LIST = {'jsonrpc': '2.0', 'id': 1, 'method': 'tools/list'}


class AgentKeys(test_mail.HttpBase):
    def mcp(self, message, **headers):
        return self.req('POST', '/mcp', message, owner=False, headers={
            'Host': f'127.0.0.1:{self.port}', **{'X-Wizard-' + k.replace('_', '-'): v for k, v in headers.items()}})[:2]

    def tools(self, agent, **more):
        status, value = self.mcp(LIST, Agent=agent, **more)
        self.assertEqual(status, 200, value)
        return {t['name'] for t in value['result']['tools']}

    def call(self, name, agent, **args):
        value = self.mcp({'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call', 'params': {'name': name, 'arguments': args}}, Agent=agent)[1]['result']
        return value['structuredContent']['error']['code'] if value['isError'] else value['structuredContent']

    def test_only_the_gateways_key_opens_mail_to_agents(self):
        for headers in ({'Grant': None}, {'Grant': None, 'Agent': 'hermes'}, {'Grant': 'wrong-key-0123456789abcdef', 'Agent': 'hermes'}):
            status, value = self.mcp(LIST, **headers)
            self.assertEqual((status, value['error']['code']), (401, 'gateway_grant_required'), headers)
        self.assertIn('mail_draft', self.tools('hermes'))
        doc = json.loads(self.grants_file.read_text())
        self.grants_file.write_text(json.dumps({**doc, 'incoming': []}))  # a box whose gateway row is not written yet
        self.assertEqual(self.mcp(LIST, Grant=None, Agent='anything')[0], 200)

    def test_an_agent_sees_and_does_what_its_own_level_allows(self):
        self.g.levels = {'hermes': 'draft_only', 'main': 'draft_only', 'reader': 'read_only'}
        self.m.levels = {'hermes': 'draft_only', 'main': 'draft_only'}
        every = self.tools('hermes')
        self.assertEqual(self.tools('reader'), {'mail_accounts', 'mail_list', 'mail_read'})
        self.assertEqual(self.tools('new'), {'mail_accounts'})
        self.assertIn('mail_delete_draft', every)
        self.assertEqual(len(self.call('mail_list', 'hermes')['messages']), 4)
        self.assertEqual({m['source'] for m in self.call('mail_list', 'reader')['messages']}, {'google'})
        self.assertEqual(self.call('mail_list', 'new'), 'agent_access_denied')  # never the list another agent just got
        self.assertEqual(self.call('mail_list', 'new', account=ME), 'agent_access_denied')
        self.assertEqual([a for s in self.call('mail_accounts', 'new')['sources'] for a in s['accounts']], [])  # not even the addresses
        self.assertEqual(set(self.g.grants_seen), {self.g.grant})  # Mail vouches for the name

    def test_an_older_source_never_gets_mails_grant_with_an_agents_name(self):
        self.call('mail_list', 'helper')
        self.assertEqual(set(self.g.grants_seen), {None})
        self.g.levels = {'helper': 'read_only'}  # the Google app is updated while Mail still trusts the old answer
        self.assertEqual({m['source'] for m in self.call('mail_list', 'helper')['messages']}, {'google', 'microsoft'})
        self.assertEqual(self.g.grants_seen[-1], self.g.grant)

    def test_a_slow_source_never_hides_the_tools(self):
        slow = self.app.mailbox.sources['google']
        slow.call = lambda *a, **k: time.sleep(4) or {}
        began = time.monotonic()
        self.assertIn('mail_draft', self.tools('hermes'))
        self.assertLess(time.monotonic() - began, 3.5)

    def test_a_source_that_is_away_counts_as_it_last_answered(self):
        self.g.levels, self.m.levels = {'reader': 'read_only'}, {}
        google = self.app.mailbox.sources['google']
        ask = google.call
        self.assertEqual(self.tools('reader'), {'mail_accounts', 'mail_list', 'mail_read'})
        def down(*a, **k):
            raise test_mail.sources.MailError(503, 'source_unavailable', 'starting')
        google.call = down  # restarting: refuses at once
        self.assertEqual(self.tools('reader'), {'mail_accounts', 'mail_list', 'mail_read'})
        self.assertEqual(self.tools('new'), {'mail_accounts'})  # an app that is not installed says nothing for anyone
        asked = []
        google.call = lambda *a, **k: asked.append(1) or time.sleep(4) or ask(*a, **k)
        self.assertEqual(self.tools('new'), {'mail_accounts'})
        self.assertEqual((self.tools('new'), len(asked)), ({'mail_accounts'}, 1))  # one question at a time

    def test_imap_accounts_have_a_level_per_agent_too(self):
        source = self.app.mailbox.sources['imap']
        source.search = lambda args: {'messages': []}
        old, new = {'Agent': 'old', 'Agent_Since': '1000'}, {'Agent': 'new', 'Agent_Since': str(int(time.time()) + 60)}
        (self.app.imap_access.path).unlink()
        self.app.imap_access.start(True)  # an update of a Mail that had IMAP accounts
        ask = lambda who: self.app.callers.resolve({'X-Wizard-Grant': self.GATEWAY, **{'X-Wizard-' + k.replace('_', '-'): v for k, v in who.items()}})
        self.assertEqual(source.tool('mail_search', {}, ask(old)), {'messages': []})
        with self.assertRaises(test_mail.sources.MailError):
            source.tool('mail_search', {}, ask(new))
        self.mcp(LIST, **new)
        status, value, _ = self.req('GET', '/api/imap')
        self.assertEqual([(a['id'], a['level']) for a in value['agent_access']['agents']], [('main', 'draft_only'), ('new', 'no_access'), ('_before', 'draft_only')])
        status, value, _ = self.req('POST', '/api/imap/agent-access', {'mail': 'read_only', 'agent': 'new'})
        self.assertEqual((status, value['agent_access']['mail']), (200, 'draft_only'))
        self.assertEqual(source.tool('mail_search', {}, ask(new)), {'messages': []})
        self.assertEqual(self.req('POST', '/api/imap/agent-access', {'mail': 'everything'})[0], 400)
        self.assertEqual(self.req('POST', '/api/imap/agent-access', {'mail': 'read_only'}, owner=False)[0], 401)


if __name__ == '__main__':
    unittest.main()
