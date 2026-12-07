// A deterministic app-server peer; ARSI still runs its real Codex adapter and delivery pipeline.
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const send = (message) => process.stdout.write(JSON.stringify(message) + '\n');
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') send({ id: msg.id, result: {} });
  if (msg.method === 'config/read')
    send({
      id: msg.id,
      result: { config: { windows: { sandbox: 'elevated' } }, origins: {} },
    });
  if (msg.method === 'thread/start')
    send({ id: msg.id, result: { thread: { id: 'stub' } } });
  if (msg.method !== 'turn/start') return;
  const { workspace, mode, incident, userInstructions } = JSON.parse(
    fs.readFileSync('incident.json', 'utf8'),
  );
  fs.appendFileSync(
    path.join(workspace, 'diagnosis.log'),
    incident.trigger + '\n',
  );
  const unsafe = fs.existsSync(path.join(workspace, 'remote-job'));
  const actions = [];
  const file = 'settings/recipe.yaml';
  const recipe = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (mode === 'repair' && !unsafe) {
    recipe.bindings.step.config.timeout = 100;
    if (recipe.budget && userInstructions === 'Operations limit: 12')
      recipe.budget.operations = 12;
    fs.writeFileSync(file, JSON.stringify(recipe));
    fs.writeFileSync(
      'settings/environment.json',
      JSON.stringify({ ARSI_TEST_REPAIRED: '1' }),
    );
    actions.push('Updated worker timeout and environment');
  }
  const text =
    recipe.bindings.step.config.scenario === 'invalid'
      ? 'bad reply'
      : JSON.stringify({
          decision: unsafe ? 'blocked' : 'retry',
          reason: unsafe ? 'Remote job outcome unknown' : 'Safe to retry',
          evidence: ['business.log'],
          actions,
        });
  send({
    method: 'item/completed',
    params: { item: { type: 'agentMessage', text } },
  });
  send({ method: 'turn/completed', params: { turn: { status: 'completed' } } });
});
