// Loaded only in the detached server group leader. A closed IPC channel also
// detects SIGKILL, when the launcher's normal cleanup cannot run. The group ID
// belongs to this live process, so it cannot have been recycled.
function stopGroup() {
  process.kill(-process.pid, 'SIGTERM');
}

if (process.connected) {
  process.once('disconnect', stopGroup);
  process.channel.unref();
} else {
  stopGroup();
}
