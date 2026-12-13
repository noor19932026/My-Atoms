import { useEffect, useRef, useState } from "react";

// Both views use the same key. Writes are user actions only, so receiving a
// storage event never echoes the state back to the other tab.
export function useTrial<T>(id: string, initial: T, valid: (value: T) => boolean) {
  const key = "studio.trial.v1." + id;
  const initialRef = useRef(initial);
  const current = useRef(initial);
  const [value, setValue] = useState(initial);
  const [ready, setReady] = useState(false);
  const [temporary, setTemporary] = useState(false);

  useEffect(() => {
    function read() {
      try {
        const raw = localStorage.getItem(key);
        const saved = raw ? JSON.parse(raw) : initialRef.current;
        if (!valid(saved)) return;
        current.current = saved;
        setValue(saved);
      } catch { setTemporary(true); }
    }
    function sync(event: StorageEvent) {
      if (event.key === key || event.key === null) read();
    }
    read();
    setReady(true);
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [key, valid]);

  function update(action: (old: T) => T) {
    if (!ready) return;
    const next = action(current.current);
    if (next === current.current) return;
    current.current = next;
    setValue(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
      setTemporary(false);
    } catch { setTemporary(true); }
  }
  return { value, ready, update, temporary };
}
