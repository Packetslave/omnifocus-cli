import { Command } from 'commander';
import { runMcpServer } from '../mcp/server.js';

export function createMcpCommand(): Command {
  const cmd = new Command('mcp')
    .description('Run OmniFocus MCP server')
    .option('--http <port>', 'Serve streamable HTTP at 127.0.0.1:<port>/mcp instead of stdio')
    .option('--allowed-hosts <hosts>', 'With --http: comma-separated Host headers to accept; others get 403');

  cmd.action(async (opts: { http?: string; allowedHosts?: string }) => {
    await runMcpServer(opts.http ? { port: Number(opts.http), allowedHosts: opts.allowedHosts?.split(',') } : undefined);
  });

  return cmd;
}
