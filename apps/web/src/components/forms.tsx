"use client";

import { createContext, startTransition, useActionState, useContext, useState, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { useT } from "./i18n-client";

export type FormState =
  | {
      error?: string;
      ok?: string;
      /** Shown once, with a copy button: a new API key. */
      secret?: string;
      /** Shown large, to read from a distance: the sorting lane after a scan. */
      big?: string;
      /** A link to copy or share (a card payment link). */
      link?: string;
      /** Recovery codes, shown once in a grid. */
      codes?: string[];
    }
  | undefined;
type Action = (prev: FormState, fd: FormData) => Promise<FormState>;

const Pending = createContext(false);

/** A form bound to a server action that shows the action's error or success message inline. */
export function ActionForm({ action, className, children }: { action: Action; className?: string; children: ReactNode }) {
  const [state, run, pending] = useActionState(action, undefined);
  return (
    <form
      action={run}
      className={className}
      // Submitting by hand keeps what the person typed when the action returns an error:
      // a plain form action would reset every field.
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget, (e.nativeEvent as SubmitEvent).submitter);
        startTransition(() => run(fd));
      }}
    >
      <Pending value={pending}>{children}</Pending>
      {state?.error && (
        <p role="alert" className="mt-2 basis-full rounded-lg bg-danger-soft px-3 py-2 text-[13px] text-danger">
          {state.error}
        </p>
      )}
      {state?.ok && (
        <p role="status" className="mt-2 basis-full rounded-lg bg-ok-soft px-3 py-2 text-[13px] text-ok">
          {state.ok}
        </p>
      )}
      {state?.secret && <SecretBox value={state.secret} />}
      {state?.link && <LinkBox value={state.link} />}
      {state?.codes && (
        <div className="mt-2 basis-full rounded-xl bg-navy p-4 text-white">
          <ul dir="ltr" className="grid grid-cols-2 gap-x-6 gap-y-1.5 font-mono text-[15px] sm:grid-cols-5">
            {state.codes.map((c) => <li key={c}>{c}</li>)}
          </ul>
          <SecretBox value={state.codes.join("\n")} />
        </div>
      )}
      {state?.big && (
        <p aria-live="polite" className="mt-2 basis-full rounded-xl bg-navy px-4 py-3 text-center font-mono text-4xl font-bold tracking-wide text-white">
          {state.big}
        </p>
      )}
    </form>
  );
}

const VARIANT = {
  primary: "bg-accent text-white hover:bg-accent-deep shadow-sm",
  dark: "bg-navy text-white hover:bg-navy-2",
  ghost: "bg-surface text-ink ring-1 ring-inset ring-line hover:bg-paper",
  danger: "bg-surface text-danger ring-1 ring-inset ring-danger/30 hover:bg-danger-soft",
};

export function Submit({
  children,
  variant = "primary",
  size = "md",
  className = "",
  name,
  value,
  disabled = false,
}: {
  children: ReactNode;
  variant?: keyof typeof VARIANT;
  size?: "sm" | "md" | "lg";
  className?: string;
  name?: string;
  value?: string;
  disabled?: boolean;
}) {
  const t = useT();
  const status = useFormStatus();
  const pending = useContext(Pending) || status.pending;
  const sz = size === "sm" ? "h-8 px-3 text-[13px]" : size === "lg" ? "h-12 px-5 text-[15px]" : "h-10 px-4 text-sm";
  return (
    <button
      type="submit"
      name={name}
      value={value}
      disabled={pending || disabled}
      className={`inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-xl font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${sz} ${VARIANT[variant]} ${className}`}
    >
      {pending ? t("Working…") : children}
    </button>
  );
}

/** A value to copy now, because it will not be shown again. */
export function SecretBox({ value }: { value: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  return (
    <div className="mt-2 flex basis-full items-center gap-2 rounded-lg bg-navy px-3 py-2">
      <code dir="ltr" className="min-w-0 flex-1 truncate font-mono text-[13px] text-white">{value}</code>
      <button
        type="button"
        onClick={() => navigator.clipboard?.writeText(value).then(() => setCopied(true), () => setCopied(false))}
        className="shrink-0 rounded-md bg-white/10 px-2.5 py-1 text-xs font-medium text-white hover:bg-white/20"
      >
        {copied ? t("Copied") : t("Copy")}
      </button>
    </div>
  );
}

/** A link with copy and WhatsApp buttons. */
export function LinkBox({ value }: { value: string }) {
  const t = useT();
  return (
    <div className="basis-full">
      <SecretBox value={value} />
      <a href={`https://wa.me/?text=${encodeURIComponent(value)}`} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex text-sm font-medium text-accent hover:underline">
        {t("Share on WhatsApp")}
      </a>
    </div>
  );
}
