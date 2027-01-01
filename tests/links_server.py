"""Mail over a stand-in Gmail whose drafts behave like Gmail's, for tests/agent_links_browser.cjs.
Turns the agent-links switch on, writes one draft as the agent does and prints {port, host, link, folder, message} as JSON."""
import json
import threading

import test_links
from test_links import ME

t = test_links.LinkTests('test_off_adds_nothing')
t.setUp()
t.turn(True)
made = t.tool('mail_draft', account=ME, to=['anna@example.com'], subject='Re: Dinner on Friday', body='Hi Anna,\n\nFriday at seven works. See you there!\n')
mail = t.tool('mail_list', account=ME)['messages'][0]
print(json.dumps({'port': t.port, 'host': t.HOST, 'link': made['draft']['link'], 'folder': made['folder_link'], 'message': mail['link'],
                  'subject': mail['subject']}), flush=True)
threading.Event().wait()
