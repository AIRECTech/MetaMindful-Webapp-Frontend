import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect } from "react";
import { api } from "../lib/api";
import { getAccessToken, isGuestUser } from "../lib/auth";

export type MessageLimitNextExpansion = "gate_1" | "gate_3" | "none";
export type MessageLimitStatus = "active" | "limit_reached" | "waiting" | "hard_locked";

export interface MessageLimitState {
  usedCount: number;
  allowance: number;
  remaining: number;
  didCompleteGate1: boolean;
  didCompleteGate3: boolean;
  nextExpansion: MessageLimitNextExpansion;
  isNearLimit: boolean;
  isWaitingForReset: boolean;
  isHardLocked: boolean;
  status: MessageLimitStatus;
  resetAt: string | null;
}

export interface MessageLimitConfig {
  initialAllowance: number;
  guestInitialAllowance: number;
  userInitialAllowance: number;
  gate1AdditionalMessages: number;
  gate3Options: number[];
  nearLimitThreshold: number;
  resetDurationMinutes: number;
  hardLockDurationMinutes: number;
  configVersion: number;
}

export interface MessageLimitData {
  state: MessageLimitState;
  config: MessageLimitConfig;
}

export const MESSAGE_LIMIT_QUERY_KEY = ["chat", "message-limit"] as const;

export function useMessageLimit(enabled = true) {
  const queryClient = useQueryClient();
  const hasToken = !!getAccessToken();

  const query = useQuery<MessageLimitData>({
    queryKey: MESSAGE_LIMIT_QUERY_KEY,
    queryFn: async () => {
      const res = await api.get("/chat/message-limit");
      return res.data.data as MessageLimitData;
    },
    enabled: enabled && hasToken,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
  });

  // Auto-claim pending Gate 1 bonus after a guest converts to a signed-in user
  useEffect(() => {
    const pendingClaim = sessionStorage.getItem("pending_gate_1_claim") === "true";
    if (!pendingClaim || isGuestUser() || !hasToken) return;

    sessionStorage.removeItem("pending_gate_1_claim");
    api
      .post("/chat/message-limit/action", { action: "gate_1" })
      .then((res) => {
        if (res.data?.data) {
          queryClient.setQueryData(MESSAGE_LIMIT_QUERY_KEY, res.data.data);
        } else {
          queryClient.invalidateQueries({ queryKey: MESSAGE_LIMIT_QUERY_KEY });
        }
      })
      .catch(() => {
        queryClient.invalidateQueries({ queryKey: MESSAGE_LIMIT_QUERY_KEY });
      });
  }, [hasToken, queryClient]);

  // Auto-refresh when an active resetAt timestamp expires
  useEffect(() => {
    const resetAt = query.data?.state?.resetAt;
    if (!resetAt) return;
    const msRemaining = new Date(resetAt).getTime() - Date.now();
    if (msRemaining <= 0) {
      queryClient.invalidateQueries({ queryKey: MESSAGE_LIMIT_QUERY_KEY });
      return;
    }
    const timer = setTimeout(() => {
      queryClient.invalidateQueries({ queryKey: MESSAGE_LIMIT_QUERY_KEY });
    }, Math.min(msRemaining + 500, 2_147_483_647));
    return () => clearTimeout(timer);
  }, [query.data?.state?.resetAt, queryClient]);

  const updateFromLimitState = useCallback(
    (nextState?: MessageLimitState | null) => {
      if (!nextState) return;
      queryClient.setQueryData<MessageLimitData>(MESSAGE_LIMIT_QUERY_KEY, (old) => {
        if (!old) {
          queryClient.invalidateQueries({ queryKey: MESSAGE_LIMIT_QUERY_KEY });
          return old;
        }
        return {
          ...old,
          state: nextState,
        };
      });
    },
    [queryClient]
  );

  const actionMutation = useMutation({
    mutationFn: async (payload: { action: "gate_1" | "gate_3" | "wait"; amount?: number }) => {
      const res = await api.post("/chat/message-limit/action", payload);
      return res.data.data as MessageLimitData;
    },
    onSuccess: (updated) => {
      queryClient.setQueryData(MESSAGE_LIMIT_QUERY_KEY, updated);
    },
  });

  const refresh = useCallback(() => {
    return queryClient.invalidateQueries({ queryKey: MESSAGE_LIMIT_QUERY_KEY });
  }, [queryClient]);

  return {
    limitState: query.data?.state ?? null,
    limitConfig: query.data?.config ?? null,
    isLoading: query.isLoading,
    performAction: actionMutation.mutateAsync,
    isPerformingAction: actionMutation.isPending,
    updateFromLimitState,
    refresh,
  };
}

