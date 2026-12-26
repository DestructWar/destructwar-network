# Changelog

This project follows [Semantic Versioning](https://semver.org).

## 1.0.0

First release.

- Real ICMP ping: echo requests sent by the Windows ICMP API and timed with a high resolution clock. Never an HTTP request dressed up as a ping.
- Jitter and loss: median, average, 95th percentile, jitter, loss and interruptions for each target.
- Where is the problem: measure your router and a remote host together, and the tool names the likely side.
- Trace route: every hop with three measurements and optional names.
- DNS lookup: a, AAAA, MX, TXT, NS, CNAME and SOA, answered by the server you choose.
- Export: every packet as CSV, or a full report as JSON.
