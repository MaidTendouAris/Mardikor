import { desktopErrorMessage } from "./desktop";

export type MessageLevel = "success" | "info" | "warning" | "error";
export interface Message {
  id: number;
  text: string;
  level: MessageLevel;
  source?: string;
  details?: { text: string; actionLabel?: string; onAction?: () => void }[];
  actionLabel?: string;
  onAction?: () => void;
  time: number;
  count: number;
}

interface Messages {
  history: Message[];
  current: ReadonlyMap<string, Message>;
  toast?: Message;
}

let serial = 0;
let state: Messages = { history: [], current: new Map() };
const listeners = new Set<() => void>();
export const getMessages = () => state;
export function subscribeMessages(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function publish(next: Messages) {
  state = next;
  listeners.forEach((listener) => listener());
}
export function notify(
  text: string,
  level: MessageLevel | boolean = "success",
  source?: string,
  options?: { announce?: boolean; actionLabel?: string; onAction?: () => void },
) {
  const message: Message = {
    id: ++serial,
    text: desktopErrorMessage(text),
    time: Date.now(),
    count: 1,
    source,
    actionLabel: options?.actionLabel,
    onAction: options?.onAction,
    level: typeof level === "boolean" ? (level ? "error" : "success") : level,
  };
  const previous = state.history.find(
    (item) =>
      item.level === message.level &&
      item.text === message.text &&
      item.source === source,
  );
  if (previous) message.count += previous.count;
  publish({
    ...state,
    toast: options?.announce === false ? state.toast : message,
    history: [
      message,
      ...state.history.filter((item) => item !== previous),
    ].slice(0, 100),
  });
}
export type Notify = typeof notify;

export function registerMessage(
  key: string,
  fields: Pick<
    Message,
    "text" | "level" | "source" | "details" | "actionLabel" | "onAction"
  >,
  announce: boolean,
) {
  const current = new Map(state.current);
  const message = { ...fields, id: ++serial, time: Date.now(), count: 1 };
  current.set(key, message);
  publish({ ...state, current, toast: announce ? message : state.toast });
  return () => {
    if (state.current.get(key) !== message) return;
    const next = new Map(state.current);
    next.delete(key);
    publish({
      ...state,
      current: next,
      toast: state.toast === message ? undefined : state.toast,
    });
  };
}

export function dismissToast(id: number) {
  if (state.toast?.id === id) publish({ ...state, toast: undefined });
}
export function clearHistory() {
  publish({ ...state, history: [], toast: undefined });
}
