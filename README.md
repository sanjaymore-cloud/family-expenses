# Family Expenses

A private expense tracker for the family that installs from the browser (a PWA). It works on iPhone and Android with no App Store and costs nothing to run.

- Add expenses quickly by hand, using categories, payment methods, quick templates and suggested shop names
- Edit or delete any entry, with an undo for deletes
- Bills, premiums and investments such as LIC, Star Health and PPF, plus monthly salaries for the cook and cleaner, with paid / partial / overdue tracking
- Reports by month, 6 months, calendar year, financial year (Apr–Mar) or a custom range, by category, person, payment method and shop, with CSV export and print to PDF
- Saved on the phone, so it works offline, and synced to **your own Google Sheet**, which both phones share
- Reminders in the app, as Google Calendar alerts, and in a morning email

## Security

| What | How |
|---|---|
| Opening the app | 6–8 digit PIN or a password. After 5 wrong tries it locks for 30 s, and the wait doubles with each further wrong try. It locks itself after 1–15 minutes of inactivity, and after 1 minute in the background. |
| Data on the phone | Encrypted with AES-256-GCM, using a key made from your PIN with PBKDF2 (400,000 rounds). Without the PIN, the stored data can't be read. |
| Google Sheet link | Every request carries a 256-bit secret key. The key is stored only inside the encrypted data on each phone and in the script's private settings. It is **never** in this code. |
| Website code | Public on GitHub Pages, but it contains no data and no keys. A strict Content-Security-Policy only allows connections to Google Apps Script. |
| The Sheet | Stays private in your Google Drive. Text that looks like a formula is stored as plain text, so it can't run. |

> Choose a PIN that isn't your birthday or a pattern. Don't share the **setup code** in group chats, because anyone who has it can read and change the family's data. If it ever leaks, run `rotateToken` (step 2) and reconnect both phones.

---

## One-time setup (about 15 minutes)

### 1. Put the app on GitHub Pages
1. Sign in at github.com and create a **new repository**, for example `family-expenses`. Set it to **Public**, because Pages is free only for public repositories.
2. Upload **all the files in this folder**, keeping the folder structure (`index.html`, `sw.js`, `manifest.webmanifest`, `.nojekyll`, `css/`, `js/`, `icons/`). Use **Add file → Upload files** and drag the folder contents in. The `apps-script` folder can be uploaded too, since it contains no secrets.
3. Go to **Settings → Pages**. Under *Build and deployment*, choose **Deploy from a branch**, then branch **main** and folder **/ (root)**, and press **Save**.
4. After about a minute your app is live at `https://<your-username>.github.io/family-expenses/`.

### 2. Create the Google Sheet backend
1. On a computer, go to sheets.google.com and create a blank sheet named **Family Expenses**.
2. Open **Extensions → Apps Script**. Delete what's there and paste in the whole of `apps-script/Code.gs`. Press 💾 Save.
3. Open **Project Settings** (⚙️ on the left) and set the **Time zone** to *(GMT+05:30) India Standard Time*.
4. Back in the **Editor**, choose `setup` in the function dropdown and press **Run**. Allow the permissions: Google will warn that the app isn't verified, because you wrote it. Click **Advanced → Go to … (unsafe) → Allow**.
5. Open **Execution log** and copy the **SECRET KEY**. This step created the sheet tabs, a *Summary* tab, a *Family Expenses – Payments* calendar, and a 7 AM daily reminder job.
6. Click **Deploy → New deployment** and choose ⚙️ **Web app**.
   - Execute as: **Me**
   - Who has access: **Anyone**. This is needed so the phones can connect, and the secret key still protects everything.
   - Click **Deploy** and copy the **Web app URL**, which ends in `/exec`.

Optional:
- **Reminder email for your son as well:** in the script, edit the addresses inside `setReminderEmails`, then run it.
- **Calendar alerts on your son's phone:** in Google Calendar on a computer, open *Family Expenses – Payments* → ⋮ → **Settings and sharing → Share with specific people**, and add his Gmail address. On his phone, set that calendar's default notifications, for example 1 day before and at the event time.

### 3. Your iPhone
1. Open the GitHub Pages link in **Safari**. Tap **Share → Add to Home Screen → Add**.
2. Open the app from the home screen icon. Enter your name (e.g. *Dad*) and create your PIN.
3. Under **Connect Google Sheet**, paste the **Web app URL** and the **Secret key**, then tap **Connect**.

### 4. Your son's Android phone
1. On your iPhone go to **Settings → Set up another phone**, enter your PIN, and tap **Copy code**. Give him the code in person, or send it in a private message and delete it afterwards.
2. On his phone, open the link in **Chrome**, then tap ⋮ → **Add to Home screen / Install app**.
3. He opens the app, enters his name and PIN, then pastes the **setup code** under **Connect Google Sheet**.

Done. Both phones now share all expenses.

---

## Using it
- **+** adds an expense. Tick *Save as a quick template* for things you repeat, like milk or petrol.
- Tap any expense to **edit** or **delete** it.
- **Bills** tab: set the amounts for *Cook* and *Cleaner*, and add LIC, Star Health, PPF and so on, each with its due date. **Pay** records a payment. Paying less than the full amount shows as *partly paid*, and paying for a future month counts as an *advance*.
- **Reports** tab: month, 6 months, year, FY or a custom range, filtered by person. Use *Export CSV* or *Print / Save PDF*.
- **Syncing** happens on every change, when you open the app, and every 5 minutes while it's open. The pill at the top right shows the status, and tapping it syncs now. Without internet, entries are saved on the phone and upload later.

## Updating the app
Replace the changed files in the GitHub repository. Phones pick up the new version the next time the app is opened online. Bump `CACHE` in `sw.js` when you change files.

## Forgot the PIN?
Tap **Forgot PIN?** and type RESET. This erases the data **on that phone only**. Reconnect to the Google Sheet and everything that was synced comes back.

## Limitations
- iPhone home-screen web apps can't run in the background or show their own push notifications. That's why reminders also go through Google Calendar and email.
- No fingerprint or Face ID unlock. A PIN or password is used instead.
- No receipt photos in this version.
