// Thali Coach — Push Notification Server
// This tiny server stores each phone's push subscription and sends
// real push notifications at scheduled times (meal / water / workout),
// even when the phone is locked or the app is fully closed.

const express = require('express');
const webpush = require('web-push');
const cors = require('cors');
const fs = require('fs');
const path = require('path');

const app = express();
app.use(cors());
app.use(express.json());

// ---------- VAPID keys ----------
// These identify your server to Apple/Google's push services.
// Pre-generated for you — you can regenerate your own anytime at
// https://vapidkeys.com if you prefer, just update both here and
// in the app's index.html (PUBLIC key only needs to go there).
const VAPID_PUBLIC_KEY = 'BNKBln8syy4fnBhx6n2tv_DVEjJoov2z7N--inOjW5vebRvYhgKFREQGoedQ4lEfC9oKc1PruW1HNbGzFIw4zpE';
const VAPID_PRIVATE_KEY = 'ebx3QiMG8UV3K_sjlk2ePOD39i11p77eaB_22e_R_ao';

webpush.setVapidDetails(
  'mailto:thali-coach@example.com',
  VAPID_PUBLIC_KEY,
  VAPID_PRIVATE_KEY
);

// ---------- Simple file-based storage ----------
// Stores subscriptions + each user's diet/routine schedule so the
// server knows WHEN to send reminders. Good enough for a single
// person's use; swap for a real database if you ever need multi-user.
const DATA_FILE = path.join(__dirname, 'data.json');

function loadData() {
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch (e) {
    return { subscriptions: {}, schedules: {} };
  }
}
function saveData(data) {
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
}

let db = loadData();

// ---------- Routes ----------

// Health check
app.get('/', (req, res) => {
  res.send('Thali Coach push server is running.');
});

// App calls this once to get the public key needed for subscribing.
app.get('/vapid-public-key', (req, res) => {
  res.json({ publicKey: VAPID_PUBLIC_KEY });
});

// App calls this after the user allows notifications, sending the
// browser's push subscription object plus their reminder preferences.
app.post('/subscribe', (req, res) => {
  const { userId, subscription, schedule } = req.body;
  if (!userId || !subscription) {
    return res.status(400).json({ error: 'userId and subscription are required' });
  }
  db.subscriptions[userId] = subscription;
  if (schedule) db.schedules[userId] = schedule;
  saveData(db);
  res.json({ ok: true });
});

// App calls this whenever the user edits their diet/routine/settings,
// so the server always has the latest times to remind them about.
app.post('/update-schedule', (req, res) => {
  const { userId, schedule } = req.body;
  if (!userId || !schedule) {
    return res.status(400).json({ error: 'userId and schedule are required' });
  }
  db.schedules[userId] = schedule;
  saveData(db);
  res.json({ ok: true });
});

// Unsubscribe (e.g. user turns off notifications)
app.post('/unsubscribe', (req, res) => {
  const { userId } = req.body;
  delete db.subscriptions[userId];
  saveData(db);
  res.json({ ok: true });
});

// ---------- Sending a push ----------
async function sendPush(userId, title, body, icon) {
  const sub = db.subscriptions[userId];
  if (!sub) return;
  try {
    await webpush.sendNotification(
      sub,
      JSON.stringify({ title, body, icon: icon || '🔔' })
    );
  } catch (err) {
    // 410/404 means the subscription is dead (user uninstalled, etc.)
    if (err.statusCode === 410 || err.statusCode === 404) {
      delete db.subscriptions[userId];
      saveData(db);
    } else {
      console.error('Push failed for', userId, err.statusCode, err.message);
    }
  }
}

// ---------- Scheduler ----------
// Every minute, check every user's schedule against the current
// time and fire any reminder whose slot just started. This is what
// keeps working even when the phone is locked, because it runs on
// the SERVER, not on the phone.
const lastFired = {}; // dedupe key -> true, cleared daily

function nowInTZ(tz) {
  // Returns {hh, mm, dateKey} in the user's timezone (default IST)
  const now = new Date();
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz || 'Asia/Kolkata',
    hour: '2-digit', minute: '2-digit', hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit'
  });
  const parts = Object.fromEntries(fmt.formatToParts(now).map(p => [p.type, p.value]));
  return {
    hh: parseInt(parts.hour, 10),
    mm: parseInt(parts.minute, 10),
    dateKey: `${parts.year}-${parts.month}-${parts.day}`
  };
}

function checkAllSchedules() {
  for (const userId of Object.keys(db.schedules)) {
    const schedule = db.schedules[userId]; // array of {hh, mm, title, body, icon, id}
    if (!Array.isArray(schedule)) continue;
    const { hh, mm, dateKey } = nowInTZ(schedule.timezone);

    schedule.forEach((item) => {
      if (item.hh === hh && item.mm === mm) {
        const key = `${userId}-${dateKey}-${item.id}`;
        if (lastFired[key]) return;
        lastFired[key] = true;
        sendPush(userId, item.title, item.body, item.icon);
      }
    });
  }
}

setInterval(checkAllSchedules, 30 * 1000); // check twice a minute for accuracy

// Clean up old dedupe keys once a day so the object doesn't grow forever
setInterval(() => {
  const cutoff = nowInTZ().dateKey;
  Object.keys(lastFired).forEach((k) => {
    if (!k.includes(cutoff)) delete lastFired[k];
  });
}, 6 * 60 * 60 * 1000);

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Thali Coach push server listening on port ${PORT}`);
});
