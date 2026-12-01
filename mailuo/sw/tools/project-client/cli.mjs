#!/usr/bin/env node
import {readFile, writeFile} from 'node:fs/promises';
import {text} from 'node:stream/consumers';
import {parseArgs} from 'node:util';
import {z} from 'zod/v4';
import {commands, runCommand} from './commands.mjs';
import {projectHttp} from './http.mjs';

const {positionals, values} = parseArgs({allowPositionals: true, options: {
  input: {type: 'string'}, file: {type: 'string'}, output: {type: 'string'}, help: {type: 'boolean', short: 'h'},
}});
async function main() {
  const [name, ...extra] = positionals;
  if (extra.length) throw Error('每次仅接受一个命令');
  if (values.help || !name) {
    if (name && Object.hasOwn(commands, name)) return z.toJSONSchema(commands[name].schema);
    return {usage: 'node tools/project-client/cli.mjs COMMAND [--input request.json|-] [--file input.mlproj] [--output new.mlproj]',
      help: '使用 COMMAND --help 查看参数。', commands: Object.keys(commands)};
  }
  if (values.file && (name !== 'open' || values.input)) throw Error('--file 仅用于 open，且不能与 --input 同用');
  if (values.output && name !== 'export') throw Error('--output 仅用于 export');
  let input = {};
  if (values.input) {
    const source = values.input === '-' ? await text(process.stdin) : await readFile(values.input, 'utf8');
    input = JSON.parse(source.replace(/^\uFEFF/, ''));
  }
  if (values.file) input = {bytesBase64: (await readFile(values.file)).toString('base64')};
  const result = await runCommand(await projectHttp(), name, input);
  if (!values.output) return result;
  await writeFile(values.output, Buffer.from(result.bytesBase64, 'base64'), {flag: 'wx', mode: 0o600});
  return {revision: result.revision, output: values.output};
}
try { process.stdout.write(JSON.stringify(await main()) + '\n'); }
catch (error) { process.stderr.write(error.message + '\n'); process.exitCode = 1; }
