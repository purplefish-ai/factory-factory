# Session dispatch module

A steer of a human message that is not acknowledged before its deadline stops
the runtime and leaves the message queued with no automatic resend, because the
provider may already have consumed it.
