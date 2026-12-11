# Streaming Markdown

- **One clock.** In a foreground tab the chat state's delta coalescer commits
  streamed text at most once per 100 ms window (other events flush it early;
  hidden tabs throttle the timer), and `TextRenderer` has no throttle of its
  own. A second timer in the renderer runs out of phase with the window, and the
  two delays add. The coalescing test checks the 100 ms bound through the real
  renderer.
- **Zero stagger.** Live replies fade each word in over 120 ms with zero
  stagger. Streamdown's backlog budget is soft: a nonzero stagger can queue
  seconds of animation for a large burst.
- **Timing budget.** A delta waits at most one 100 ms window, then fades for 120
  ms: about 245 ms to full opacity including the backend's 25 ms batching.
  Rendering, paint and scheduling add to it, so it is not a hard maximum,
  particularly in a busy or hidden tab. The user chose this trade over a shorter
  character-reveal target (#2880).
