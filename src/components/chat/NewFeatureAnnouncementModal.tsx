import { useState, useEffect } from "react";
import { useLocation } from "react-router-dom";
import { Heart, Mic, X } from "lucide-react";
import { api } from "../../lib/api";

const FEATURE_NAME = "Voice & Wellness";
const STORAGE_VISIT_COUNT_KEY = "airec_voice_wellness_feature_visits";
const SESSION_SHOWN_KEY = "airec_voice_wellness_feature_shown_session";
const MAX_VISITS = 3;

export function NewFeatureAnnouncementModal() {
  const [isOpen, setIsOpen] = useState(false);
  const location = useLocation();

  useEffect(() => {
    // Check if current route is a chat page
    const pathname = location.pathname;
    const isChatPage =
      pathname === "/user" ||
      pathname.startsWith("/user/chat") ||
      pathname.startsWith("/guest") ||
      pathname === "/start-chat";

    if (!isChatPage) return;

    // Check total visits/impressions shown so far
    const currentVisits = parseInt(localStorage.getItem(STORAGE_VISIT_COUNT_KEY) || "0", 10);
    if (currentVisits >= MAX_VISITS) return;

    // Check if already shown in this browser session (1 per visit)
    const shownThisSession = sessionStorage.getItem(SESSION_SHOWN_KEY) === "true";
    if (shownThisSession) return;

    // Mark as shown for this visit and increment visit counter
    sessionStorage.setItem(SESSION_SHOWN_KEY, "true");
    localStorage.setItem(STORAGE_VISIT_COUNT_KEY, String(currentVisits + 1));

    // Display modal after a brief delay for smooth entrance
    const timer = setTimeout(() => {
      setIsOpen(true);
    }, 400);

    return () => clearTimeout(timer);
  }, [location.pathname]);

  const handleGotIt = async () => {
    // Hide popup immediately for this visit
    setIsOpen(false);

    // Send tracking request to backend to save feature click with user IP
    try {
      await api.post("/track/feature-click", {
        featureName: FEATURE_NAME,
      });
    } catch (err) {
      // Non-blocking error handling
      console.error("Failed to log feature click:", err);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-[2px] transition-all duration-300">
      {/* Modal Dialog Card */}
      <div 
        className="relative bg-white dark:bg-[#1E232F] rounded-[28px] sm:rounded-[32px] p-6 sm:p-7 shadow-[0_20px_60px_-10px_rgba(0,0,0,0.18)] border border-gray-100 dark:border-gray-800 max-w-[360px] sm:max-w-[395px] w-full flex flex-col items-center text-center animate-in fade-in zoom-in-95 duration-200"
        role="dialog"
        aria-modal="true"
        aria-labelledby="feature-modal-title"
      >
        <button
          type="button"
          onClick={() => setIsOpen(false)}
          className="absolute right-4 top-4 p-1 text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 transition cursor-pointer"
          aria-label="Close"
        >
          <X className="w-5 h-5" />
        </button>

        {/* Visual Mockup Card Container: 1st Voice, 2nd Health */}
        <div className="w-full mt-3 py-6 px-4 rounded-[22px] bg-[#f4f6f9] dark:bg-gray-800/70 border border-[#E2E8F0]/70 dark:border-gray-700/80 flex items-center justify-center gap-4">
          <div
            className="w-16 h-16 rounded-2xl bg-white dark:bg-gray-850 shadow-[0_6px_18px_rgba(0,0,0,0.08)] border border-gray-100 dark:border-gray-700 flex items-center justify-center"
            title="Voice Input"
          >
            <Mic className="w-7 h-7 text-gray-900 dark:text-white" strokeWidth={2.2} />
          </div>
          <div
            className="w-16 h-16 rounded-2xl bg-white dark:bg-gray-850 shadow-[0_6px_18px_rgba(0,0,0,0.08)] border border-gray-100 dark:border-gray-700 flex items-center justify-center"
            title="Health & Wellness"
          >
            <Heart className="w-7 h-7 text-[#FF4D6D] fill-[#FF4D6D]" />
          </div>
        </div>

        {/* Feature Tag Pill */}
        <div className="inline-flex items-center justify-center bg-[#E8F1FA] text-[#1E3A8A] dark:bg-blue-950/60 dark:text-blue-300 text-[12.5px] font-medium px-3.5 py-1 rounded-full mt-6 tracking-tight">
          What’s new: Voice &amp; Wellness
        </div>

        {/* Headline */}
        <h2 
          id="feature-modal-title" 
          className="text-[21px] sm:text-[23px] font-bold text-gray-900 dark:text-white mt-4 tracking-tight leading-snug"
        >
          More ways to stay connected
        </h2>

        {/* Subtitle / Description */}
        <p className="text-[13.5px] sm:text-[14px] text-gray-500 dark:text-gray-400 mt-2.5 leading-relaxed max-w-[295px] sm:max-w-[320px] text-center">
          Get personalized wellness notifications and use voice input to turn your speech into editable text
        </p>

        <p className="text-[11.5px] text-gray-400 dark:text-gray-500 mt-3 text-center">
          Health stays off until you turn it on in settings
        </p>

        {/* Got it! Button */}
        <button
          onClick={handleGotIt}
          type="button"
          className="mt-5 mb-1 px-8 py-2.5 rounded-full bg-[#F5C242] hover:bg-[#ebba3b] active:scale-[0.98] text-[#1E1E1E] font-medium text-[14.5px] shadow-sm transition-all duration-150 cursor-pointer"
        >
          Got it!
        </button>
      </div>
    </div>
  );
}
