import { useEffect, useRef, useState } from "react";
import { errorText, isAbort } from "./api.ts";

export function useResource<T>(
  key: string | null,
  load: (signal: AbortSignal) => Promise<T>,
) {
  const loader = useRef(load);
  loader.current = load;
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{
    key: string | null;
    data: T | null;
    loading: boolean;
    error: string | null;
  }>({ key: null, data: null, loading: false, error: null });
  useEffect(() => {
    if (key === null) return;
    const controller = new AbortController();
    setState((previous) => ({
      key,
      data: previous.key === key ? previous.data : null,
      loading: true,
      error: null,
    }));
    loader
      .current(controller.signal)
      .then((data) => {
        if (!controller.signal.aborted)
          setState({ key, data, loading: false, error: null });
      })
      .catch((error) => {
        if (!controller.signal.aborted && !isAbort(error))
          setState((previous) => ({
            ...previous,
            loading: false,
            error: errorText(error),
          }));
      });
    return () => controller.abort();
  }, [key, revision]);
  const visible =
    key === null || state.key !== key
      ? { data: null, loading: key !== null, error: null }
      : state;
  return {
    ...visible,
    reload: () => setRevision((value) => value + 1),
    update: (updater: (data: T) => T) =>
      setState((previous) =>
        previous.key === key && previous.data !== null
          ? { ...previous, data: updater(previous.data) }
          : previous,
      ),
  };
}

export function useMutationSignal() {
  const controllers = useRef(new Set<AbortController>());
  useEffect(
    () => () => {
      controllers.current.forEach((controller) => controller.abort());
      controllers.current.clear();
    },
    [],
  );
  return () => {
    const controller = new AbortController();
    controllers.current.add(controller);
    return {
      signal: controller.signal,
      done: () => controllers.current.delete(controller),
    };
  };
}
