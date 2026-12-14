/** Retries an advisory notice only while an opponent has not acknowledged an authoritative snapshot. */
export function createVersionDelivery(send: (version: number) => void) {
  let pending: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => { clearTimeout(timer); pending = undefined; };
  return {
    publish(version: number) {
      if (pending !== undefined && version <= pending) return;
      stop();
      pending = version;
      send(version);
      timer = setTimeout(() => {
        send(version);
        timer = setTimeout(() => { send(version); pending = undefined; }, 1000);
      }, 750);
    },
    seen(version: number) {
      if (pending !== undefined && version >= pending) stop();
    },
    stop,
  };
}
