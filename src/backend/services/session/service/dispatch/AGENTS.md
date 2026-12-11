# Session dispatch module

A steer of a human message that is not acknowledged within 10 seconds stops the
runtime before the queue is released, and leaves the message queued with no
automatic resend, because the provider may already have consumed it.
