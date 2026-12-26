// Runs the mock DevAgentForce for manual testing:
//   npm run mock-server -- --port 3200 --edition pro --auto-approve --repo /path/to/repo
import { startMockServer } from './server.ts';

const args = process.argv.slice(2);
const get = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const mock = await startMockServer({
  port: Number(get('port') ?? 3200),
  edition: get('edition') === 'pro' ? 'pro' : 'free',
  autoApprove: args.includes('--auto-approve'),
  tickMs: Number(get('tick') ?? 60),
});
for (let i = 0; i < args.length; i++) if (args[i] === '--repo' && args[i + 1]) mock.addRepo(args[i + 1]!);
console.log(`Mock DevAgentForce on ${mock.url} (${mock.opts.edition}). Approve pairings: curl -X POST ${mock.url}/__mock/approve`);
