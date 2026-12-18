# Family Allowance

A private chore and allowance app for one family. A child sees their chores, what they're on track to earn, and their savings. Parents check chores, log reminders and deductions, and run payday.

It runs on free plans: [Supabase](https://supabase.com) for the data and [Netlify](https://netlify.com) for the website. Each family sets up its own copy, so nobody else can see your data. There's no tracking and no ads.

It runs as a website you can install from Chrome, or as an Android app you build yourself. The Android app adds phone notifications, the camera, and a fingerprint or PIN lock.

## How the allowance works

These are the starting rules. Parents can change the amounts, times and chores in the app.

- The allowance is $100 a month, paid in halves on the 1st and 15th. 20% goes into savings and is never docked.
- Daily chores cost $2 if missed, but **only after a parent logged a reminder**. After the reminder there's an hour of grace, or until the due time if that's later.
- Weekly chores cost $5 if missed. No reminder is needed.
- A missed chore can be made up within 48 hours of its due time to get half back.
- A parent can ask for a redo. Fixed within 24 hours, it costs nothing. Otherwise it costs half.
- No more than $25 can be deducted in each half. Past that, parents decide on a privilege instead.
- Parents can waive any deduction, and the child can dispute one.
- The first month is practice: deductions show as "would have cost" and nothing is taken out.

It supports one child and one or more parents. Amounts are in US dollars.

## Get the code

You need [Node.js](https://nodejs.org) 22.18 or newer and [Git](https://git-scm.com).

```powershell
git clone https://github.com/branchms/familyallowance.git
```
```powershell
cd familyallowance
```

## Try it first (demo mode)

Demo mode runs the whole app on this PC with pretend data. It doesn't need Supabase, and it resets every time you stop it.

```powershell
npm install
```
```powershell
npm run demo
```

Open http://localhost:5173. Every password is `demo`. The bar at the top moves the clock forward, so you can watch deadlines and paydays happen.

To try it on a phone, connect the phone to the same Wi-Fi and open the "Network" address the command prints. If Windows asks about the firewall, allow private networks only. Press Ctrl+C to stop.

## Set up the real one

Do these once, in order. Run every command in this folder.

### 1. Create the Supabase project

1. Sign in at https://supabase.com/dashboard and choose **New project**. Don't reuse a project that holds something else.
2. Name it `family-allowance`, pick a US region, and let it generate a database password. Save that password in your password manager.
3. When the project is ready, copy its **project ref**: the letters in the address after `/project/`.

### 2. Connect this folder to it

1. Copy the settings file:

   ```powershell
   Copy-Item .env.example .env.local
   ```
2. In Supabase, open **Project Settings > API Keys**. Copy the **publishable key** and a **secret key**.
3. Open `.env.local` and fill in every value. The address is `https://YOUR-PROJECT-REF.supabase.co`. Choose the names now, because they become the account names.

`.env.local` stays on this PC. The secret key can bypass every access rule, so never put it in Netlify, a chat or an email.

### 3. Create the database

Sign in to the Supabase command-line tool. It opens your browser:

```powershell
npx supabase@latest login
```

Link this folder to the project. Replace `YOUR-PROJECT-REF`, and enter the database password when asked:

```powershell
npx supabase@latest link --project-ref YOUR-PROJECT-REF
```

Create the tables, access rules, starting chores and background job:

```powershell
npx supabase@latest db push --remote
```

### 4. Deploy the server functions

```powershell
npx supabase@latest functions deploy api tick --use-api
```

### 5. Create the accounts

This asks you to choose a password for each person. It also uses this PC's time zone, begins with the next pay period (an upcoming 1st or 15th), and starts the 15-minute background job and checks that it answers:

```powershell
npm run setup
```

It's safe to run again if something goes wrong partway.

### 6. Turn off sign-ups

In Supabase, open **Authentication > Sign In / Providers** and turn off **Allow new users to sign up**. Strangers couldn't see anything even with it on, but there's no reason to let them make accounts.

### 7. Put the web app on Netlify

Build the app. This uses `.env.local` and fills the `dist` folder:

```powershell
npm run build
```

Open https://app.netlify.com/drop and drag the whole `dist` folder onto the page. Netlify shows the site address, which is the link for everyone's phone.

**To publish an update later,** build again, open the site in Netlify, go to **Deploys**, and drag `dist` there. Using the Drop page again would make a second site with a different address.

Only upload `dist`, never the whole project folder: `.env.local` holds your secret key.

### 8. Install it on each phone

1. Open the site address in Chrome and sign in. Parents tap **Parent mode** at the bottom.
2. Open Chrome's menu and choose **Add to Home screen**, then **Install**.

Until the first pay period, the child sees a countdown, the chore list and an explanation of how everything works. Parents can already change chores and settings under **More**.

## Build the Android app (optional)

You need [Android Studio](https://developer.android.com/studio), opened once so it installs its tools.

```powershell
npm run apk
```

The app lands in `apk/Family-Allowance.apk`. The first build takes a few minutes. Everyone installs the same file, and what they see depends on who signs in.

**Back up the `signing` folder** somewhere private, such as your password manager. It's made by the first build. Without it you can't update the installed app; everyone would have to uninstall and start over.

### Put it on a phone

1. Copy the file to the phone by USB, or through your own cloud storage.
2. Open it on the phone. If Android asks, allow that app to install unknown apps.
3. Sign in. To turn on the lock, tap the bell, then **Lock with fingerprint or PIN**.

To update later, build again and open the new file on the phone. It installs over the old one and stays signed in.

### Turn on phone notifications

Without this step the app still works, but notifications only show inside it.

1. At https://console.firebase.google.com, create a project. It's free, and you can turn Google Analytics off.
2. Add an Android app with the package name `app.familyallowance`. Download `google-services.json` into this folder and skip the remaining steps Firebase shows.
3. Open **Project settings > Service accounts**, choose **Generate new private key**, and save that file in this folder too. Treat it like a password.
4. Connect them. This moves both files to where they belong and gives the key to your server:

   ```powershell
   npm run push
   ```
5. Build the app again with `npm run apk` and install it on each phone. Choose **Allow** when it asks about notifications.

During quiet hours, notifications wait until morning. The exception is a reminder a parent sends, because that one starts the clock.

## Day to day

| To do this | Go here |
|---|---|
| Change a chore, its days, due time or deduction | More > Chores |
| Change the allowance, savings percentage or cap | More > Allowance and cap |
| Change or extend the practice month | More > Practice mode |
| Change the grace, redo or make-up time, quiet hours or due-soon notifications | More > Timing |
| Mark holidays, summer break or a trip | More > Days off |
| Reset a forgotten password | More > Passwords |
| See the chore list and rules the way the child does | More > See what they're told |
| The child changes their own password | Bell > Change my password |

Changes to a chore apply from the next time it comes up. Allowance, savings and cap changes start with the next pay period.

If both parents forget their passwords, reset one in Supabase under **Authentication > Users**.

In the web version, the child only sees a reminder when they open the app. Consider staying in practice mode until notifications work on their phone.

## Backups

Supabase's free plan has no automatic backups. This saves every table to the `backups` folder. Photos aren't included:

```powershell
npm run backup
```

Once a month, after payday, is a good habit. Keep a copy somewhere other than this PC.

## If something's wrong

- **Chores don't appear in the morning.** In Supabase, open **Edge Functions > tick > Logs**. It should run every 15 minutes. Running `npm run setup` again reconnects it.
- **The app says you're offline but you aren't.** Supabase pauses free projects after about a week without activity. Open the project in the dashboard and choose **Restore**.
- **You changed or updated the code.** Run the `db push` command in step 3 for database changes, then step 4 for server changes, step 7 for the website and `npm run apk` for the Android app.

## For whoever works on the code

| Folder | What's in it |
|---|---|
| `src/` | The screens |
| `supabase/functions/_shared/engine/` | Money and time rules. Pure functions, used by the server and the screens |
| `supabase/functions/_shared/server/` | What each action does, and the clock-driven job |
| `supabase/functions/api`, `tick` | Entry points: one for the app, one for the background job |
| `supabase/migrations/` | Tables, access rules and starting data |
| `android/` | The Android app around the same screens |
| `dev/` | The demo server and test database |
| `tests/` | Engine tests, plus server tests against a real in-memory Postgres |

`npm test` runs the tests. `npm run build` checks types and builds the app.

The app can't write to the database directly. Every change goes through the `api` function, which runs the deadline rules first, then the action, in one transaction.

## License

[MIT](LICENSE). Use it, change it and share it. It comes with no warranty.
