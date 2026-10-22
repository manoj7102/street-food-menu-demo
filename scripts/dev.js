import { spawn } from "node:child_process";

const commands = [
  ["backend", ["run", "dev", "--workspace", "backend"]],
  ["frontend", ["run", "dev", "--workspace", "frontend"]],
];
const children = commands.map(([name, args]) => {
  const child = spawn("npm", args, { stdio: "inherit", env: process.env, shell: process.platform === "win32" });
  child.on("exit", (code) => {
    if (code && code !== 0) {
      console.error(`${name} stopped with exit code ${code}.`);
      process.exitCode = code;
      stopAll();
    }
  });
  return child;
});

function stopAll() {
  for (const child of children) if (!child.killed) child.kill("SIGTERM");
}

process.once("SIGINT", stopAll);
process.once("SIGTERM", stopAll);
