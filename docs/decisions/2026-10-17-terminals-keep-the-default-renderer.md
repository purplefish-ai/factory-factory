# Terminals keep the default renderer

Originally decided on 2026-10-17 in #2482.

## Context

The xterm WebGL addon was a candidate for faster replay and bursts.
`scripts/benchmarks/terminal-webgl.mjs` compares it with the default renderer on
one, four and eight terminals, including context loss and unsupported-GPU
fallback.

## Decision

Terminals use xterm's default renderer, and the WebGL addon is not a dependency.
On an Apple M4, WebGL showed no consistent replay, burst or frame-time gain;
differences changed direction between runs. It added initialization time (49 ms
against 8 ms for eight terminals) and about 1 MiB of glyph atlas per terminal.

## Consequences

- Enabling WebGL later needs an owned context-loss subscription, reliable
  disposal with fallback, and a comparison on more devices and workloads.
  Disposed contexts are not explicitly lost
  ([xtermjs/xterm.js#6068](https://github.com/xtermjs/xterm.js/issues/6068)).
