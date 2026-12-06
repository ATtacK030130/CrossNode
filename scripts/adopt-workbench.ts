import { adoptInstalledWorkbenchConfig } from './installed-workbench-storage.ts';
const args = process.argv.slice(2);
if (args.length !== 2 || args[0] !== '--config' || !args[1])
  throw new Error('Usage: node scripts/adopt-workbench.ts --config <existing host.json>. Close Crossnode first.');
const config = await adoptInstalledWorkbenchConfig(args[1]);
console.log(JSON.stringify({ adopted_config: config, data_moved: false, message: 'Installed Crossnode will use this existing workbench. Keep its data directory in place.' }));
