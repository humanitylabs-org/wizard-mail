"""Who is calling, and a mail level per agent (wizard-os#2076): app/agent_levels.py, the same file in five apps."""
import hashlib
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'app'))
import agent_levels as al  # noqa: E402

KEY, MAIL = 'gateway-key-0123456789abcdef', 'mail-grant-0123456789abcdef'


def row(who, key):
    return {'from': who, 'sha256': hashlib.sha256(key.encode()).hexdigest()}


class WhoIsCalling(unittest.TestCase):
    def setUp(self):
        self.file = Path(tempfile.mkdtemp()) / 'grants.json'
        self.grants = al.Grants(str(self.file))

    def write(self, *rows):
        self.file.write_text(json.dumps({'incoming': list(rows), 'outgoing': {}}))

    def refused(self, headers):
        with self.assertRaises(al.Refused) as caught:
            self.grants.resolve(headers)
        return caught.exception.status, caught.exception.code

    def test_an_agent_needs_the_gateways_key(self):
        self.write(row(al.GATEWAY, KEY), row('wizard-mail', MAIL))
        for headers in ({}, {'X-Wizard-Agent': 'anything'}, {'X-Wizard-Agent': 'main'}, {'X-Wizard-Grant': 'x' * 40, 'X-Wizard-Agent': 'hermes'}):
            self.assertEqual(self.refused(headers), (401, 'gateway_grant_required'), headers)
        caller = self.grants.resolve({'X-Wizard-Grant': KEY, 'X-Wizard-Agent': 'phil', 'X-Wizard-Agent-Label': 'Phil%20%C3%A9', 'X-Wizard-Agent-Since': '12'})
        self.assertEqual((caller, caller.label, caller.since), ('agent:phil', 'Phil \u00e9', 12))
        self.assertEqual(self.grants.resolve({'X-Wizard-Grant': KEY}), 'agent:main')
        self.assertEqual(self.refused({'X-Wizard-Grant': KEY, 'X-Wizard-Agent': '../x'}), (400, 'invalid_agent'))

    def test_an_app_acts_for_the_owner_or_passes_an_agent_on(self):
        self.write(row(al.GATEWAY, KEY), row('wizard-mail', MAIL))
        self.assertEqual(self.grants.resolve({'X-Wizard-Grant': MAIL}), 'app:wizard-mail')
        phil = al.Agent.named('phil', 'Phil \u00e9', 12)
        passed = self.grants.resolve({'X-Wizard-Grant': MAIL, **al.relay(phil)})
        self.assertEqual((passed, passed.label, passed.since), (phil, phil.label, 12))

    def test_a_box_without_the_gateways_row_keeps_its_tools_as_the_main_agent(self):
        for write in (lambda: None, lambda: self.file.write_text('{}'), lambda: self.write(row('wizard-mail', MAIL))):
            write()
            self.assertEqual(self.grants.resolve({'X-Wizard-Agent': 'anything'}), 'agent:main')
        self.assertEqual(al.Grants(None).resolve({}), 'agent:main')

    def test_a_file_that_cannot_be_trusted_opens_nothing(self):
        other = self.file.with_name('other.json')
        other.write_text('{}')
        for bad in ('{not json', '[]', '{"incoming": 3}', ' ' * (al.MAX_GRANTS_FILE + 1)):
            self.file.write_text(bad)
            self.assertEqual(self.refused({})[0], 401, bad[:20])
        self.file.unlink()
        self.file.symlink_to(other)
        self.assertEqual(self.refused({})[0], 401)
        self.file.unlink()
        self.file.mkdir()
        self.assertEqual(self.refused({})[0], 401)


class Levels(unittest.TestCase):
    OLD, NEW = al.Agent.named('old', 'Old', 100), al.Agent.named('new', 'New', 300)

    def doc(self, existing=True):
        doc = {}
        self.assertTrue(al.start(doc, 'draft_only', existing, now=200))
        self.assertFalse(al.start(doc, 'read_only', existing, now=999))  # once
        return doc

    def level(self, doc, caller, main='draft_only'):
        return al.level(doc, caller, main)

    def test_existing_agents_keep_the_shared_level_and_new_ones_start_at_none(self):
        doc = self.doc()
        undated, silent = al.Agent.named('undated', '', 0), al.Agent.named('silent')
        self.assertEqual([self.level(doc, c) for c in ('agent:main', 'agent:hermes', self.OLD, undated, self.NEW, silent)],
                         ['draft_only', 'draft_only', 'draft_only', 'draft_only', 'no_access', 'draft_only'])  # silent: an older Agent Service, which says no date
        self.assertEqual([self.level(self.doc(False), c) for c in ('agent:hermes', self.OLD, self.NEW, silent)], ['draft_only', 'no_access', 'no_access', 'no_access'])

    def test_the_owner_sets_one_agent(self):
        doc = self.doc()
        with self.assertRaises(al.Refused):
            al.choose(doc, 'read_only', '../x', 'draft_only')
        al.choose(doc, 'no_access', 'quiet', 'draft_only')  # picked before its first call here
        self.assertEqual(self.level(doc, al.Agent.named('quiet', '', 100)), 'no_access')
        self.assertTrue(al.seen(doc, self.NEW, now=400))
        self.assertFalse(al.seen(doc, self.NEW, now=500))
        self.assertEqual(al.choose(doc, 'read_only', 'new', 'draft_only'), 'draft_only')
        self.assertEqual([self.level(doc, c) for c in ('agent:main', self.OLD, self.NEW)], ['draft_only', 'draft_only', 'read_only'])
        again = al.Agent.named('new', 'New', 900)  # deleted, and another one made with its name
        self.assertEqual(self.level(doc, again), 'no_access')
        al.seen(doc, again, now=901)
        self.assertEqual(self.level(doc, again), 'no_access')

    def test_one_level_for_all_lowers_everyone_and_raises_nobody(self):
        doc = self.doc()
        al.seen(doc, self.OLD, now=400)
        al.seen(doc, self.NEW, now=400)
        self.assertEqual(al.choose(doc, 'read_only', None, 'draft_only'), 'read_only')
        unseen = al.Agent.named('unseen', '', 50)
        self.assertEqual([self.level(doc, c) for c in (self.OLD, unseen, self.NEW)], ['read_only', 'read_only', 'no_access'])
        al.choose(doc, 'draft_only', None, 'read_only')
        self.assertEqual([self.level(doc, c) for c in (self.OLD, unseen, self.NEW)], ['read_only', 'read_only', 'no_access'])

    def test_settings_lists_the_main_agent_and_those_that_called_lately(self):
        doc = self.doc()
        al.seen(doc, al.Agent.named('hermes', 'This agent'), now=400)
        al.seen(doc, self.OLD, now=400)
        al.seen(doc, self.NEW, now=400 + 31 * al.DAY)
        self.assertEqual([(r['id'], r['label'], r['level']) for r in al.listed(doc, 'draft_only', now=500)],
                         [('main', 'Main agent', 'draft_only'), ('new', 'New', 'no_access'), ('old', 'Old', 'draft_only'), ('_before', 'Other agents', 'draft_only')])
        # An agent that can use mail stays listed however long it is quiet; one at No access goes after a month.
        self.assertEqual([r['id'] for r in al.listed(doc, 'draft_only', now=400 + 90 * al.DAY)], ['main', 'old', '_before'])
        self.assertEqual([r['id'] for r in al.listed(self.doc(False), 'draft_only')], ['main'])  # a fresh install has no earlier agents

    def test_the_owner_lowers_earlier_agents_that_never_called(self):
        doc, quiet = self.doc(), al.Agent.named('quiet', '', 50)
        al.seen(doc, self.OLD, now=400)
        al.seen(doc, self.NEW, now=400)
        self.assertEqual(al.choose(doc, 'no_access', al.OTHERS, 'draft_only'), 'draft_only')
        # The listed agents have their own row and keep what it shows.
        self.assertEqual([self.level(doc, c) for c in ('agent:main', self.OLD, self.NEW, quiet)], ['draft_only', 'draft_only', 'no_access', 'no_access'])
        al.choose(doc, 'read_only', al.OTHERS, 'draft_only')
        self.assertEqual([self.level(doc, c) for c in (self.OLD, self.NEW, quiet)], ['draft_only', 'no_access', 'read_only'])
        with self.assertRaises(al.Refused):
            al.choose(self.doc(False), 'read_only', al.OTHERS, 'draft_only')

    def test_nobody_has_access_the_owner_cannot_see(self):
        doc = self.doc()
        al.choose(doc, 'read_only', 'picked', 'draft_only')
        for n in range(al.MAX_AGENTS + 20):
            al.seen(doc, al.Agent.named(f'a{n}', '', 100), now=400 + n)
        self.assertEqual(len(doc['agents']), al.MAX_AGENTS)
        ids = [r['id'] for r in al.listed(doc, 'draft_only', now=1000)]
        self.assertEqual([x in ids for x in ('picked', 'a0', f'a{al.MAX_AGENTS + 19}', al.OTHERS)], [True, False, True, True])

    def test_the_file_survives_a_restart_and_a_corrupt_one_opens_nothing(self):
        path = Path(tempfile.mkdtemp()) / 'levels.json'
        path.write_text('{"mail": "read_only"}')  # written before there was a level per agent
        levels = al.MailLevels(path)
        levels.start(False)
        old = al.Agent.named('old', 'Old', 100)
        self.assertEqual((levels.level(), levels.level(old)), ('read_only', 'read_only'))
        levels.seen(old)
        levels.set_mail('no_access', 'old')
        again = al.MailLevels(path)
        again.start(True)
        self.assertEqual([(r['id'], r['level_label']) for r in again.mail_view()['agents']], [('main', 'Read-only'), ('old', 'No access'), ('_before', 'Read-only')])
        self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        path.write_text('{oops')
        self.assertEqual((again.level(), again.level(old)), ('no_access', 'no_access'))
        with self.assertRaises(al.Refused):
            again.set_mail('send')
        with self.assertRaises(al.Refused):
            again.set_mail(['draft_only'])


if __name__ == '__main__':
    unittest.main()
