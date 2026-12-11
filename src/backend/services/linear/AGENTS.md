# Linear capsule

This capsule owns the `@linear/sdk` client and every request made through it. It
never stores, encrypts or decrypts an API key: callers pass a decrypted key.
