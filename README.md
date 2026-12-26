<div align="center">
  <img src="app/favicon.svg" width="72" height="72" alt="">
  <h1>DestructWar Network</h1>
  <p>Real ICMP ping, jitter, packet loss, traceroute and DNS testing for Windows with live charts and JSON or CSV export.</p>
  <p><a href="https://github.com/DestructWar/destructwar-network/releases/latest"><strong>Download for Windows</strong></a> &nbsp;|&nbsp; <a href="#use">How to use it</a> &nbsp;|&nbsp; <a href="CHANGELOG.md">Changelog</a></p>
</div>

![Three targets measured side by side](docs/screenshots/latency.png)

## What it does

| | |
|---|---|
| **Real ICMP ping** | Echo requests sent by the Windows ICMP API and timed with a high resolution clock. Never an HTTP request dressed up as a ping |
| **Jitter and loss** | Median, average, 95th percentile, jitter, loss and interruptions for each target |
| **Where is the problem** | Measure your router and a remote host together, and the tool names the likely side |
| **Trace route** | Every hop with three measurements and optional names |
| **DNS lookup** | A, AAAA, MX, TXT, NS, CNAME and SOA, answered by the server you choose |
| **Export** | Every packet as CSV, or a full report as JSON |

## Install

Requires Windows 10 or 11, 64 bit.

**Installer.** Download the setup file from [Releases](https://github.com/DestructWar/destructwar-network/releases/latest). It installs for your account only and needs no administrator rights. The file is not code signed, so Windows SmartScreen warns about an unknown publisher. Compare its SHA-256 with `SHA256SUMS.txt` from the same release before you continue:

```powershell
Get-FileHash .\destructwar-network-setup-1.0.0.exe
```

**From source.** With [Node.js](https://nodejs.org) 22 or newer. The tool itself has no dependencies, so `npm install` is not needed:

```sh
git clone https://github.com/DestructWar/destructwar-network.git
cd destructwar-network
npm start
```

The interface opens in your browser. `npm run sample` starts it with generated data, which is what the screenshots show.

## Use

1. Add a host, or pick your router and a public server.
2. Press **Start** and let it run while the problem occurs.
3. Read the summary below each chart. A gap in the line is a lost packet, not a slow one.
4. **Export** the session to share it with your provider.

![The route to a host](docs/screenshots/trace.png)

## Good to know

- **Jitter** is the average difference between consecutive replies. **Interruptions** are three or more losses in a row.
- A router may ignore or delay ping while forwarding traffic normally. A silent hop in a trace is not a fault by itself.

## Limits

- Some hosts and networks block ICMP. They show as loss although they work.
- The interval cannot go below 0.5 seconds in the interface, out of respect for the hosts you measure.

## Privacy

Everything stays on your PC. There is no telemetry, update check or account. Packets go only to the hosts you enter and to the DNS server you choose. The interface talks to a small server that listens on this computer only and requires a random key for each session. Details are in [SECURITY.md](SECURITY.md).

## Development

```sh
npm install        # type checker and Electron, for development only
npm test           # unit, service and browser tests, need Chrome or Edge
npm run typecheck
npm run desktop    # the desktop window
npm run package    # the installer, written to release/
```

| Folder | Content |
|---|---|
| `app` | Interface, plain ES modules without a build step |
| `server` | Local server. `native.cs` holds every call into Windows |
| `desktop` | Electron window around the same server |
| `test` | Automated tests |

## License

[MIT](LICENSE). The bundled Onest and JetBrains Mono fonts are under the [SIL Open Font License](app/ds/fonts).
