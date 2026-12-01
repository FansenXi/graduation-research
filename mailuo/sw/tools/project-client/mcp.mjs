#!/usr/bin/env node
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {commands, runCommand} from './commands.mjs';
import {projectHttp} from './http.mjs';

const http = await projectHttp();
const server = new McpServer({name: 'mailuo-project', version: '1.0.0'});
for (const [name, command] of Object.entries(commands)) {
  server.registerTool('project_' + name, {description: command.description, inputSchema: command.schema}, async args => {
    const result = await runCommand(http, name, args);
    return {content: [{type: 'text', text: JSON.stringify(result)}]};
  });
}
await server.connect(new StdioServerTransport());
