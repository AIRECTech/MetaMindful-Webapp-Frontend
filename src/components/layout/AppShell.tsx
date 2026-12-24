import type { PropsWithChildren } from "react";
import { useEffect, useState } from "react";
import { Toaster } from "react-hot-toast";
import { useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router-dom";
import { Sidebar } from "./Sidebar";
import { Topbar } from "./Topbar";
import { GuestTopbar } from "./GuestTopbar";
import { LayoutProvider } from "../../contexts/LayoutContext";
import { isAuthenticated, isGuestUser } from "../../lib/auth";
import { initializePushNotifications } from "../../lib/notifications";
import { toast } from "react-hot-toast";
import { AppClipBanner } from "./AppClipBanner";
import { SmartAppBanner } from "./SmartAppBanner";

export function AppShell({ children }: PropsWithChildren) {
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  // Re-evaluate auth state on every route change so navigating from login→guest
  // picks up the freshly-set guest token without requiring a full page reload.
  const [showSidebar, setShowSidebar] = useState(() => isAuthenticated());
  const [isGuest, setIsGuest] = useState(() => isGuestUser());
  const [authenticated, setAuthenticated] = useState(() => isAuthenticated());
  const [showEnableNotifPrompt, setShowEnableNotifPrompt] = useState(() =>
    typeof window !== "undefined" &&
    "Notification" in window &&
    Notification.permission === "default"
  );

  useEffect(() => {
    const syncAuth = () => {
      setShowSidebar(isAuthenticated());
      setIsGuest(isGuestUser());
      setAuthenticated(isAuthenticated());
    };
    syncAuth();
    window.addEventListener("storage", syncAuth);
    const interval = setInterval(syncAuth, 2000);
    return () => {
      window.removeEventListener("storage", syncAuth);
      clearInterval(interval);
    };
  }, [location.pathname]);

  const handlePushNotification = (notification: any) => {
    // Show toast notification when received in foreground
    toast.success(notification.title + ": " + notification.body, {
      duration: 5000,
    });

    // Also show native Chrome/browser notification in foreground.
    // Use ServiceWorkerRegistration.showNotification first because Mobile Chrome
    // throws "Illegal constructor" on `new Notification(...)`.
    if (typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted") {
      const notifTitle = notification.title || "MetaMindful";
      const threadId = notification.data?.threadId;
      const targetRoute = threadId
        ? (isGuest ? `/guest/${threadId}` : `/user/chat/${threadId}`)
        : (isGuest ? "/guest" : "/user");
      const notifOptions: NotificationOptions = {
        body: notification.body,
        icon: "/logo.png",
        badge: "/logo.png",
        tag: notification.id || undefined,
        data: {
          ...notification.data,
          click_action: targetRoute,
        },
      };

      if ("serviceWorker" in navigator) {
        navigator.serviceWorker.ready
          .then((reg) => reg.showNotification(notifTitle, notifOptions))
          .catch((notifErr) => {
            console.warn("Could not show SW notification:", notifErr);
          });
      } else {
        try {
          const browserNotif = new Notification(notifTitle, notifOptions);
          browserNotif.onclick = () => {
            window.focus();
            if (threadId) {
              navigate(targetRoute);
            }
            browserNotif.close();
          };
        } catch (notifErr) {
          console.warn("Could not show browser notification:", notifErr);
        }
      }
    }

    // Trigger a refetch of notifications to update the bell
    queryClient.invalidateQueries({ queryKey: ["notifications"] });

    // Refresh the open chat thread & sidebar list in real time
    const notifThreadId = notification.data?.threadId;
    if (notifThreadId) {
      queryClient.invalidateQueries({ queryKey: ["thread", notifThreadId] });
      queryClient.invalidateQueries({ queryKey: ["threads"] });
    }
  };

  // Initialize push notifications when user is authenticated (including guest sessions).
  // Automatically asks for permission if still "default", and registers token if "granted".
  useEffect(() => {
    if (!authenticated || typeof window === "undefined" || !("Notification" in window)) {
      return;
    }
    if (Notification.permission === "denied") {
      setShowEnableNotifPrompt(false);
      return;
    }
    initializePushNotifications(handlePushNotification)
      .then(() => {
        if ("Notification" in window) {
          setShowEnableNotifPrompt(Notification.permission === "default");
        }
      })
      .catch((error) => {
        console.error("Failed to initialize push notifications:", error);
      });
  }, [authenticated, isGuest, queryClient, navigate]);

  const handleEnableNotificationsClick = async () => {
    await initializePushNotifications(handlePushNotification);
    if ("Notification" in window) {
      setShowEnableNotifPrompt(Notification.permission === "default");
    }
  };

  // Also refresh thread & notifications when service worker receives a background push
  useEffect(() => {
    if (!authenticated || typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
      return;
    }
    const handleSwMessage = (event: MessageEvent) => {
      if (event.data?.type === "PUSH_NOTIFICATION_RECEIVED") {
        queryClient.invalidateQueries({ queryKey: ["notifications"] });
        if (event.data.threadId) {
          queryClient.invalidateQueries({ queryKey: ["thread", event.data.threadId] });
          queryClient.invalidateQueries({ queryKey: ["threads"] });
        }
      }
    };
    navigator.serviceWorker.addEventListener("message", handleSwMessage);
    return () => {
      navigator.serviceWorker.removeEventListener("message", handleSwMessage);
    };
  }, [authenticated, isGuest, queryClient]);

  return (
    <LayoutProvider>
      <div className="h-screen bg-background text-foreground overflow-hidden">
        <Toaster
          position="top-right"
          toastOptions={{
            duration: 4000,
            className: "!bg-white dark:!bg-[#2f364a] !text-[#8f8f8f] dark:!text-white !rounded-xl !shadow-lg border border-gray-100 dark:border-none",
            style: {
              padding: '12px 24px',
            },
          }}
        />
        <div className="flex h-full relative flex-col">
          {/* App Clip banner — shown on all pages when in a clip session */}
          <AppClipBanner />
          <SmartAppBanner />
          {authenticated && showEnableNotifPrompt && (
            <div className="bg-amber-50 dark:bg-amber-900/30 border-b border-amber-200 dark:border-amber-800 px-4 py-2 flex items-center justify-between gap-3 text-xs text-amber-900 dark:text-amber-100 z-30">
              <span>Enable browser notifications to receive check-in reminders.</span>
              <div className="flex items-center gap-2 flex-shrink-0">
                <button
                  type="button"
                  onClick={handleEnableNotificationsClick}
                  className="px-3 py-1 rounded-full bg-[#FACC15] hover:bg-[#EAB308] text-black font-medium transition"
                >
                  Enable
                </button>
                <button
                  type="button"
                  onClick={() => setShowEnableNotifPrompt(false)}
                  className="text-amber-700 dark:text-amber-300 hover:underline"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}
          <div className="flex flex-1 relative overflow-hidden">
            {showSidebar ? <Sidebar /> : null}
          <div className="flex-1 flex flex-col overflow-hidden">
            {isGuest ? <GuestTopbar /> : <Topbar />}
            <main className="flex-1 overflow-hidden">{children}</main>
          </div>
            </div>
          </div>
        </div>
    </LayoutProvider>
  );
}