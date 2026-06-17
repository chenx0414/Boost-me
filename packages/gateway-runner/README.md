# @earendil-works/pi-gateway-runner

Supervises the Boost-me gateway child processes (rpc-mode, feishu-chat-bot, cron).
Spawns the `pi` CLI as child processes and exposes push-based state + log streams
for the Electron desktop shell.

## CLI

```bash
gateway-runner start                    # spawn rpc -> feishu -> cron (serial, 1s stagger)
gateway-runner stop                     # reverse-order SIGTERM, 5s grace, SIGKILL survivors
gateway-runner restart <rpc|feishu>     # restart one child
gateway-runner status                   # print current GatewayState as JSON
```

## Programmatic API

```ts
import { GatewaySupervisor } from "@earendil-works/pi-gateway-runner";

const supervisor = new GatewaySupervisor({
	cwd: process.cwd(),
	piBinary: "/usr/local/bin/pi",
	env: { FEISHU_APP_ID: "...", FEISHU_APP_SECRET: "..." },
});

supervisor.onState((state) => mainWindow.webContents.send("gateway:state", state));
supervisor.onLogs((line) => mainWindow.webContents.send("gateway:logs", line));

await supervisor.start();
```

## Architecture

Independent of `@earendil-works/pi-coding-agent` (no cycle). Uses Node's built-in
`child_process.spawn` to launch the `pi` CLI. The `cron` slot is a stub in this
MVP — see `docs/implementation-notes.html` for the rationale.
