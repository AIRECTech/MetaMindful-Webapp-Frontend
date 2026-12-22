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

  useEffect(() => {
    setShowSidebar(isAuthenticated());
    setIsGuest(isGuestUser());
    setAuthenticated(isAuthenticated());
  }, [location.pathname]);

  // Initialize push notifications when user is authenticated (including guest sessions)
  useEffect(() => {
    if (authenticated) {
      initializePushNotifications((notification) => {
        // Show toast notification when received in foreground
        toast.success(notification.title + ": " + notification.body, {
          duration: 5000,
        });

        // Also show native Chrome/browser desktop notification in foreground
        if (typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted") {
          try {
            const browserNotif = new Notification(notification.title || "MetaMindful", {
              body: notification.body,
              icon: "/logo.png",
              tag: notification.id || undefined,
              data: notification.data,
            });
            browserNotif.onclick = () => {
              window.focus();
              const threadId = notification.data?.threadId;
              if (threadId) {
                navigate(isGuest ? `/guest/${threadId}` : `/user/chat/${threadId}`);
              }
              browserNotif.close();
            };
          } catch (notifErr) {
            console.warn("Could not show browser notification:", notifErr);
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
      }).catch((error) => {
        console.error("Failed to initialize push notifications:", error);
      });
    }
  }, [authenticated, isGuest, queryClient, navigate]);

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