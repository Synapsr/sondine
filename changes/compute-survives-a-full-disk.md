---
type: fixed
---

## A full disk no longer stops the compute server

When its disk filled up, a `sondine-compute` server stopped, and started again only to stop at once until there was room. It now keeps running and says so in its log (`state-unwritable`).
