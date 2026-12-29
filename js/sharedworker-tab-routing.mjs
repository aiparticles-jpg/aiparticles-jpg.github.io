/** Select the one page allowed to acknowledge Inbox records. */
export function chooseInboxProcessorPort(connectedPorts, activityByPort, currentPort = null) {
  const ports = Array.from(connectedPorts || []);
  if (!ports.length) return null;

  const activity = port => activityByPort.get(port) || {};
  const newest = candidates => candidates.sort((left, right) =>
    Number(activity(right).updatedAt || 0) - Number(activity(left).updatedAt || 0)
  )[0] || null;

  const focused = ports.filter(port =>
    activity(port).visible === true && activity(port).focused === true
  );
  if (focused.length) return newest(focused);

  const visible = ports.filter(port => activity(port).visible === true);
  if (visible.length) return newest(visible);

  return ports.includes(currentPort) ? currentPort : ports[0];
}
