import { useEffect, useState, type ReactNode } from "react";
import { Check, ThumbsDown, ThumbsUp, X } from "lucide-react";
import type { MessageLimitConfig, MessageLimitState } from "../../hooks/useMessageLimit";

/**
 * Small circular progress ring shown inside the chat input bar with hover tooltip:
 * "{usedCount}/{allowance} messages today."
 */
export function MessageLimitRing({
  usedCount,
  allowance,
}: {
  usedCount: number;
  allowance: number;
}) {
  const safeAllowance = Math.max(1, allowance);
  const remaining = Math.max(0, allowance - usedCount);
  const remainingProgress = Math.min(1, Math.max(0, remaining / safeAllowance));
  const radius = 8.5;
  const circumference = 2 * Math.PI * radius;
  // Remaining arc starts at 12 o'clock and shrinks anti-clockwise as messages are used
  const strokeDashoffset = circumference * (1 - remainingProgress);

  return (
    <div className="relative group flex items-center justify-center">
      <div
        className="p-1.5 rounded-full hover:bg-gray-200/70 transition cursor-default flex items-center justify-center"
        aria-label={`Messages: Total ${allowance}, Remaining ${remaining}`}
      >
        <svg className="h-5 w-5 -rotate-90" viewBox="0 0 22 22">
          <circle
            cx="11"
            cy="11"
            r={radius}
            fill="none"
            stroke="#d9d9dc"
            strokeWidth="2.4"
          />
          <circle
            cx="11"
            cy="11"
            r={radius}
            fill="none"
            stroke={remaining <= 0 ? "#ef4444" : "#FACC15"}
            strokeWidth="2.4"
            strokeDasharray={circumference}
            strokeDashoffset={strokeDashoffset}
            strokeLinecap="round"
          />
        </svg>
      </div>
      <div className="pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity duration-150 absolute bottom-full mb-2.5 left-1/2 -translate-x-1/2 w-48 rounded-2xl border border-gray-100 dark:border-gray-700 bg-white dark:bg-gray-800 px-4 py-3 text-left shadow-[0_10px_30px_rgba(0,0,0,0.12)] z-30">
        <p className="text-[13px] font-bold text-gray-900 dark:text-gray-100 pb-2 border-b border-gray-100 dark:border-gray-700">
          Messages
        </p>
        <div className="mt-2 space-y-1.5 text-[12.5px]">
          <div className="flex items-center justify-between">
            <span className="text-gray-500 dark:text-gray-400">Total</span>
            <span className="font-semibold text-gray-900 dark:text-gray-100 tabular-nums">
              {allowance}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-gray-500 dark:text-gray-400">Remaining</span>
            <span className="font-semibold text-gray-900 dark:text-gray-100 tabular-nums">
              {remaining}
            </span>
          </div>
        </div>
        <div className="absolute top-full left-1/2 -translate-x-1/2 border-[6px] border-transparent border-t-white dark:border-t-gray-800 drop-shadow-sm" />
      </div>
    </div>
  );
}

/**
 * Seamless warm-yellow near-limit wrapper around the chat input bar so the banner edges
 * curve smoothly into the input pill without clipping hover popovers.
 */
export function NearLimitBanner({
  show = true,
  onNeedMore,
  children,
}: {
  show?: boolean;
  onNeedMore: () => void;
  children?: ReactNode;
}) {
  if (!show) return <>{children}</>;

  return (
    <div className="bg-[#F5E28E] dark:bg-amber-900/50 rounded-[26px]">
      <div className="flex items-center justify-between gap-2 px-5 py-2.5 text-[13px] text-gray-900 dark:text-amber-100">
        <div className="flex flex-wrap items-center gap-1.5">
          <span>You’re getting close to today’s messages limit.</span>
          <button
            type="button"
            onClick={onNeedMore}
            className="font-bold text-gray-900 dark:text-amber-50 hover:opacity-80 underline underline-offset-2 inline-flex items-center gap-0.5 cursor-pointer"
          >
            Need more?
          </button>
        </div>
      </div>
      {children}
    </div>
  );
}

/**
 * Inline Gate 1 card shown to Guest users when remaining === 0 and nextExpansion === "gate_1".
 */
export function GuestGate1Card({
  additionalMessages,
  onSignupClick,
  onLoginClick,
}: {
  additionalMessages: number;
  onSignupClick: () => void;
  onLoginClick?: () => void;
}) {
  return (
    <div className="space-y-3">
      <p className="text-[14px] text-gray-800 dark:text-gray-200">
        Looks like you’re ready for a little more space to continue.
      </p>
      <div className="rounded-2xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-5 shadow-sm">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-[15px] font-semibold text-gray-900 dark:text-gray-100">
            Keep the conversation going
          </h3>
          <span className="text-[10px] font-semibold tracking-wider text-gray-400 uppercase">
            Guest Mode
          </span>
        </div>
        <p className="mt-1 text-[13.5px] text-gray-600 dark:text-gray-400">
          Sign up to get{" "}
          <span className="font-semibold text-gray-900 dark:text-gray-100">
            {additionalMessages} extra messages
          </span>{" "}
          and continue right where you left off.
        </p>

        <div className="mt-3.5 rounded-xl border border-amber-100 dark:border-gray-700 bg-[#fdfcf7] dark:bg-gray-900/40 p-3.5">
          <p className="text-xs font-semibold text-gray-800 dark:text-gray-200 mb-2">
            What you’ll get
          </p>
          <ul className="space-y-1.5 text-[13px] text-gray-700 dark:text-gray-300">
            <li className="flex items-center gap-2">
              <span className="flex h-4 w-4 items-center justify-center rounded-full bg-[#FCD34D] flex-shrink-0">
                <Check className="h-2.5 w-2.5 stroke-[3] text-gray-900" />
              </span>
              <span>{additionalMessages} extra messages</span>
            </li>
            <li className="flex items-center gap-2">
              <span className="flex h-4 w-4 items-center justify-center rounded-full bg-[#FCD34D] flex-shrink-0">
                <Check className="h-2.5 w-2.5 stroke-[3] text-gray-900" />
              </span>
              <span>Continue this conversation</span>
            </li>
            <li className="flex items-center gap-2">
              <span className="flex h-4 w-4 items-center justify-center rounded-full bg-[#FCD34D] flex-shrink-0">
                <Check className="h-2.5 w-2.5 stroke-[3] text-gray-900" />
              </span>
              <span>Keep your conversation history</span>
            </li>
          </ul>
        </div>

        <button
          type="button"
          onClick={onSignupClick}
          className="mt-4 w-full rounded-full bg-[#FCD34D] hover:bg-[#FBBF24] active:bg-[#F59E0B] py-3 px-6 text-[14px] font-semibold text-gray-900 transition cursor-pointer"
        >
          Sign up to get {additionalMessages} more messages
        </button>

        {onLoginClick && (
          <p className="mt-3 text-center text-xs text-gray-500 dark:text-gray-400">
            Already have an account?{" "}
            <button
              type="button"
              onClick={onLoginClick}
              className="font-semibold text-gray-800 dark:text-gray-200 underline underline-offset-2 hover:text-gray-900 cursor-pointer"
            >
              Sign in
            </button>
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * Signed-in Gate 1 modal ("Was this conversation helpful?" 👍 / 👎 -> +10 messages).
 */
export function SignedInGate1Modal({
  isOpen,
  additionalMessages,
  isSubmitting,
  onSelect,
  onClose,
}: {
  isOpen: boolean;
  additionalMessages: number;
  isSubmitting: boolean;
  onSelect: (helpful: boolean) => void;
  onClose?: () => void;
}) {
  const [selected, setSelected] = useState<boolean | null>(null);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="relative w-full max-w-md rounded-3xl bg-white dark:bg-gray-800 p-6 shadow-xl">
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="absolute right-4 top-4 text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"
            aria-label="Close"
          >
            <X className="h-5 w-5" />
          </button>
        )}

        <div className="rounded-2xl border border-gray-100 dark:border-gray-700 bg-gradient-to-br from-[#fffbeb] via-white to-[#f8fafc] dark:from-gray-800 dark:to-gray-900 px-6 py-5 text-center">
          <p className="text-[11px] font-semibold tracking-wider text-gray-500 dark:text-gray-400 uppercase">
            Keep the conversation going
          </p>
          <p className="mt-1 text-2xl font-bold text-gray-900 dark:text-gray-100">
            {additionalMessages} more messages
          </p>
        </div>

        <div className="mt-5 text-center">
          <h3 className="text-[18px] font-bold text-gray-900 dark:text-gray-100">
            Was this conversation helpful?
          </h3>
          <p className="mt-1 text-[13.5px] text-gray-500 dark:text-gray-400">
            One tap helps us improve. Either answer adds {additionalMessages} messages.
          </p>

          <div className="mt-5 flex items-center justify-center gap-3">
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => {
                setSelected(true);
                onSelect(true);
              }}
              className={`flex h-12 w-12 items-center justify-center rounded-full transition cursor-pointer disabled:opacity-50 ${
                selected === true || selected === null
                  ? "bg-[#FCD34D] hover:bg-[#FBBF24] text-gray-900"
                  : "bg-gray-100 hover:bg-gray-200 text-gray-700"
              }`}
              aria-label="Yes, helpful"
            >
              <ThumbsUp className="h-5 w-5" />
            </button>
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => {
                setSelected(false);
                onSelect(false);
              }}
              className={`flex h-12 w-12 items-center justify-center rounded-full transition cursor-pointer disabled:opacity-50 ${
                selected === false
                  ? "bg-[#FCD34D] hover:bg-[#FBBF24] text-gray-900"
                  : "bg-gray-100 hover:bg-gray-200 text-gray-700 dark:bg-gray-700 dark:text-gray-200"
              }`}
              aria-label="Not helpful"
            >
              <ThumbsDown className="h-5 w-5" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function formatDurationLabel(minutes: number): string {
  if (minutes % 60 === 0) {
    const hrs = minutes / 60;
    return `${hrs} ${hrs === 1 ? "hour" : "hours"}`;
  }
  return `${minutes} minutes`;
}

/**
 * Gate 2 / Gate 3 modal ("Need more messages?") dynamically rendered from config.gate3Options.
 */
export function Gate3OptionsModal({
  isOpen,
  config,
  isSubmitting,
  onContinue,
  onNotNow,
}: {
  isOpen: boolean;
  config: MessageLimitConfig;
  isSubmitting: boolean;
  onContinue: (amount: number) => void;
  onNotNow: () => void;
}) {
  const sortedOptions = [...(config.gate3Options || [10, 20])].sort((a, b) => b - a);
  const highestOption = sortedOptions[0] ?? 20;
  const [selectedAmount, setSelectedAmount] = useState<number>(highestOption);

  useEffect(() => {
    if (isOpen && sortedOptions.length > 0 && !sortedOptions.includes(selectedAmount)) {
      setSelectedAmount(sortedOptions[0]);
    }
  }, [isOpen, sortedOptions, selectedAmount]);

  if (!isOpen) return null;

  const ascendingOptions = [...sortedOptions].sort((a, b) => a - b);
  const optionsSummary =
    ascendingOptions.length > 1
      ? `${ascendingOptions.slice(0, -1).join(", ")} or ${ascendingOptions[ascendingOptions.length - 1]}`
      : `${ascendingOptions[0] ?? 10}`;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="relative w-full max-w-md rounded-3xl bg-white dark:bg-gray-800 p-6 shadow-xl">
        <h3 className="text-[22px] font-bold text-gray-900 dark:text-gray-100">
          Need more messages?
        </h3>
        <p className="mt-1.5 text-[14px] text-gray-600 dark:text-gray-400 leading-snug">
          Take {optionsSummary} more — or wait {formatDurationLabel(config.resetDurationMinutes)} for your limit to reset.
        </p>

        <div className="mt-5 space-y-3">
          {sortedOptions.map((option) => {
            const isSelected = selectedAmount === option;
            const isPopular = option === highestOption && sortedOptions.length > 1;
            return (
              <button
                key={option}
                type="button"
                onClick={() => setSelectedAmount(option)}
                className={`relative w-full flex items-center justify-between rounded-2xl border p-4 text-left transition cursor-pointer ${
                  isSelected
                    ? "border-[#f59e0b] bg-[#fffbeb] dark:bg-amber-950/30"
                    : "border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 hover:border-gray-300"
                }`}
              >
                {isPopular && (
                  <span className="absolute -top-2.5 left-3 rounded-md bg-[#FCD34D] px-2 py-0.5 text-[11px] font-semibold text-gray-900">
                    Most popular
                  </span>
                )}
                <div>
                  <p className="text-[15px] font-semibold text-gray-900 dark:text-gray-100">
                    {option} messages
                  </p>
                  <p className="text-[12.5px] text-gray-500 dark:text-gray-400">Free</p>
                </div>
                <span
                  className={`flex h-6 w-6 items-center justify-center rounded-full border ${
                    isSelected
                      ? "border-[#f59e0b] bg-[#FCD34D] text-white"
                      : "border-gray-300 dark:border-gray-600"
                  }`}
                >
                  {isSelected && <Check className="h-3.5 w-3.5 text-gray-900 stroke-[3]" />}
                </span>
              </button>
            );
          })}
        </div>

        <button
          type="button"
          disabled={isSubmitting}
          onClick={() => onContinue(selectedAmount)}
          className="mt-5 w-full rounded-full bg-[#FCD34D] hover:bg-[#FBBF24] active:bg-[#F59E0B] py-3.5 px-6 text-[15px] font-semibold text-gray-900 transition cursor-pointer disabled:opacity-50"
        >
          {isSubmitting ? "Updating..." : `Continue with ${selectedAmount} messages`}
        </button>

        <button
          type="button"
          disabled={isSubmitting}
          onClick={onNotNow}
          className="mt-3 w-full py-2 text-center text-[14px] font-medium text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white transition cursor-pointer"
        >
          Not now
        </button>

        <p className="mt-2 text-center text-[12px] text-gray-500 dark:text-gray-400">
          No interruption. Your conversation stays right here.
        </p>
      </div>
    </div>
  );
}

function formatCountdown(resetAt: string | null): string {
  if (!resetAt) return "0:00:00";
  const diffSec = Math.max(0, Math.floor((new Date(resetAt).getTime() - Date.now()) / 1000));
  const hrs = Math.floor(diffSec / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  const secs = diffSec % 60;
  return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

/**
 * Yellow countdown lock card shown when waiting for reset or hard-locked until resetAt.
 */
export function MessageLimitCountdownCard({
  limitState,
  onExpired,
  onExpandGate3,
}: {
  limitState: MessageLimitState;
  onExpired: () => void;
  onExpandGate3?: () => void;
}) {
  const [countdown, setCountdown] = useState(() => formatCountdown(limitState.resetAt));

  useEffect(() => {
    setCountdown(formatCountdown(limitState.resetAt));
    if (!limitState.resetAt) return;

    const interval = setInterval(() => {
      const next = formatCountdown(limitState.resetAt);
      setCountdown(next);
      if (new Date(limitState.resetAt!).getTime() <= Date.now()) {
        clearInterval(interval);
        onExpired();
      }
    }, 1000);

    return () => clearInterval(interval);
  }, [limitState.resetAt, onExpired]);

  const canExpandDuringWait =
    limitState.isWaitingForReset && !limitState.isHardLocked && limitState.nextExpansion === "gate_3";

  return (
    <div className="rounded-2xl border border-[#fde68a] dark:border-yellow-800 bg-[#fefce8] dark:bg-yellow-900/20 px-6 py-5 text-center shadow-sm">
      <p className="text-[17px] font-semibold text-gray-900 dark:text-yellow-100">
        Message Limit Reached
      </p>
      <p className="mt-1 text-[13.5px] text-gray-600 dark:text-yellow-200/80">
        You’ve reached the message limit for today.
      </p>
      <div className="mt-4 flex flex-col items-center gap-2">
        <span className="inline-block rounded-full bg-[#FCD34D] px-8 py-2.5 text-[14px] font-semibold text-gray-900 tabular-nums">
          Resets in {countdown}
        </span>
        {canExpandDuringWait && onExpandGate3 && (
          <button
            type="button"
            onClick={onExpandGate3}
            className="text-xs font-medium text-[#3b82f6] hover:underline cursor-pointer mt-1"
          >
            Need more messages? Click here to request more.
          </button>
        )}
      </div>
    </div>
  );
}
