import 'dotenv/config';
import { Command } from 'commander';
import { loadConfig } from '../config';
import { getDb, closeDb } from '../db/client';
import { buildServices, type Services } from '../services/index';
import { CLI_COMMANDS } from './admin/commands';
import { bootstrapAdmin } from './bootstrap-admin';

/**
 * Admin CLI: `pnpm cli <command>`. Every mutating command requires `--as
 * <admin-username>` (validated as an existing enabled admin, recorded in the
 * audit log with actor_type=cli) and delegates to the exact same admin.service
 * function as the corresponding web route (see cli/admin/commands.ts).
 */
async function main(): Promise<void> {
  const config = loadConfig();
  const db = getDb(config.DATABASE_URL);
  const noopLog = {
    error() {}, warn() {}, info() {}, debug() {}, fatal() {}, trace() {},
    child() { return noopLog; },
  } as unknown as Parameters<typeof buildServices>[0]['log'];
  const services: Services = buildServices({ db, config, log: noopLog });

  const program = new Command();
  program.name('cli').description('Base Template - WebApp Auth admin CLI');

  program
    .command('bootstrap-admin')
    .description('Create the first admin (one-time). Prints a one-time password once.')
    .action(async () => {
      const result = await bootstrapAdmin(db, config, services);
      // Printed once; only the argon2id hash is stored.
      process.stdout.write(
        `\nAdmin created: ${result.username}\n` +
          `One-time password (store securely, shown once):\n\n  ${result.oneTimePassword}\n\n` +
          `Log in on the admin host; you will be forced to change this password and enroll MFA.\n`
      );
    });

  for (const cmd of CLI_COMMANDS) {
    const c = program.command(cmd.name).description(cmd.summary);
    for (const a of cmd.args) c.argument(a.required ? `<${a.name}>` : `[${a.name}]`);
    for (const o of cmd.options ?? []) c.option(o.flag, o.description);
    c.requiredOption('--as <username>', 'Admin username performing the action');
    c.action(async (...cbArgs: unknown[]) => {
      // commander passes positional args, then the options object, then Command.
      const opts = cbArgs[cmd.args.length] as Record<string, string>;
      const positional = cbArgs.slice(0, cmd.args.length) as string[];
      const actor = await services.admin.resolveActor(opts.as ?? '');
      const result = await cmd.call(services, actor.userId, positional, opts);
      process.stdout.write(`ok: ${cmd.name}${result ? ` -> ${JSON.stringify(result)}` : ''}\n`);
    });
  }

  await program.parseAsync(process.argv);
  await closeDb();
}

main().catch(async (err) => {
  process.stderr.write(`error: ${(err as Error).message}\n`);
  await closeDb().catch(() => {});
  process.exit(1);
});
