import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TOOLS_JSON_PATH, buildToolsExport, renderToolsJson } from './orchestrator-tools-lib.ts';

const out = fileURLToPath(TOOLS_JSON_PATH);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, renderToolsJson(), 'utf-8');
console.log(`wrote ${buildToolsExport().tool_count} tools to orchestrator/tools.json`);
