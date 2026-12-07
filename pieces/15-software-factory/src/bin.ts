import { main } from './cli.js';

process.exitCode = await main(process.argv.slice(2), {
  out: (t) => console.log(t),
  err: (t) => console.error(t),
  env: process.env,
});
