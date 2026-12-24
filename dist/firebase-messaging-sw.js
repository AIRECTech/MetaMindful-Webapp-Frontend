// Import Firebase scripts
importScripts('https://www.gstatic.com/firebasejs/10.7.1/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.7.1/firebase-messaging-compat.js');

// Public Firebase Web App config so the Service Worker initializes immediately
// even when Chrome wakes it up in the background with no open tab.
let firebaseConfig = {
  apiKey: "AIzaSyCR5XCBS8Pl0YpSEta7JgrTi4tVNvOjUSY",
  authDomain: "metamindful.firebaseapp.com",
  projectId: "metamindful",
  storageBucket: "metamindful.appspot.com",
  messagingSenderId: "738813463648",
  appId: "1:738813463648:web:a7c7e8282abe0cf83d8705",
};

let messaging = null;
let isInitialized = false;

function initializeFirebase(config) {
  if (isInitialized) {
    return;
  }

  try {
    if (!firebase.apps.length) {
      firebase.initializeApp(config);
    }

    messaging = firebase.messaging();

    // Handles data-only background messages
    messaging.onBackgroundMessage((payload) => {
      console.log('[firebase-messaging-sw.js] Received background message:', payload);

      const notificationTitle = payload.notification?.title || payload.data?.title || 'MetaMindful';
      const threadId = payload.data?.threadId;
      const defaultRoute = threadId ? `/user/chat/${threadId}` : '/user';
      const notificationOptions = {
        body: payload.notification?.body || payload.data?.body || '',
        icon: '/logo.png',
        badge: '/logo.png',
        image: payload.notification?.image,
        data: {
          ...payload.data,
          click_action: payload.data?.click_action || payload.fcmOptions?.link || defaultRoute,
        },
        tag: payload.data?.notificationId || 'notification',
        requireInteraction: false,
        silent: false,
      };

      clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
        for (const client of clientList) {
          client.postMessage({
            type: 'PUSH_NOTIFICATION_RECEIVED',
            threadId: threadId || null,
          });
        }
      });

      return self.registration.showNotification(notificationTitle, notificationOptions);
    });

    isInitialized = true;
    console.log('[firebase-messaging-sw.js] Firebase initialized successfully');
  } catch (error) {
    console.error('[firebase-messaging-sw.js] Firebase initialization error:', error);
  }
}

// Initialize synchronously on Service Worker startup so background pushes
// work even after Chrome terminates the SW or closes all tabs.
initializeFirebase(firebaseConfig);

// Allow main thread to override config if needed
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'FIREBASE_CONFIG' && event.data.config?.apiKey) {
    firebaseConfig = event.data.config;
    initializeFirebase(firebaseConfig);
  }
});

// Notify open tabs to refresh thread in real time even when FCM handles
// webpush.notification display directly.
self.addEventListener('push', (event) => {
  try {
    const payload = event.data?.json();
    const threadId = payload?.data?.threadId || null;
    event.waitUntil(
      clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
        for (const client of clientList) {
          client.postMessage({
            type: 'PUSH_NOTIFICATION_RECEIVED',
            threadId,
          });
        }
      })
    );
  } catch {
    // Non-JSON push payload; ignore
  }
});

self.addEventListener('install', () => {
  console.log('[firebase-messaging-sw.js] Service worker installing');
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  console.log('[firebase-messaging-sw.js] Service worker activating');
  event.waitUntil(clients.claim());
});

// Handle notification clicks
self.addEventListener('notificationclick', (event) => {
  console.log('[firebase-messaging-sw.js] Notification click received:', event);

  event.notification.close();

  const threadId = event.notification.data?.threadId;
  const urlToOpen =
    event.notification.data?.click_action ||
    event.notification.data?.url ||
    event.notification.data?.FCM_MSG?.fcmOptions?.link ||
    (threadId ? `/user/chat/${threadId}` : '/user');

  event.waitUntil(
    clients.matchAll({
      type: 'window',
      includeUncontrolled: true,
    }).then((clientList) => {
      for (let i = 0; i < clientList.length; i++) {
        const client = clientList[i];
        const clientUrl = new URL(client.url);
        const targetUrl = new URL(urlToOpen, self.location.origin);

        if (clientUrl.pathname === targetUrl.pathname && 'focus' in client) {
          return client.focus();
        }
      }

      if (clients.openWindow) {
        return clients.openWindow(urlToOpen);
      }
    })
  );
});
