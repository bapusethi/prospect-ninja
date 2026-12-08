const { spawn } = require("child_process");
const { loadEnvLocal } = require("./loadEnvLocal");

loadEnvLocal();

const args = process.argv.slice(2);
if (args.length === 0) {
  console.error("Usage: node scripts/run-with-env.js <command> [...args]");
  process.exit(1);
}

// Without a shell, arguments with spaces ("Engineering Manager") reach the
// command intact. Windows needs the shell to find npx.cmd.
const child = spawn(args[0], args.slice(1), {
  stdio: "inherit",
  shell: process.platform === "win32",
  env: process.env,
});

child.on("exit", (code) => {
  process.exit(code ?? 1);
});
