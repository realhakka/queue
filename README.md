# Real Hakka queue

- Guests: https://realhakka.github.io/queue/
- Staff: https://realhakka.github.io/queue/staff

The pages are on GitHub Pages. GitHub Pages cannot run a timer or send notifications, so the `server` folder runs on Cloudflare (free). Guests never see that address.

## Put it online

1. **GitHub:** in the free `realhakka` organisation, create a public repository called `queue` and upload everything in this folder, including the `server` folder.
2. **GitHub Pages:** in the repository, open Settings, then Pages. Choose "Deploy from a branch", branch `main`, folder `/ (root)`, and save.
3. **Cloudflare:** create a Worker by importing the same repository. Name it `queue`, set the root directory to `server`, leave the build command empty and use `npx wrangler deploy` as the deploy command.
4. **Straight away,** open the staff link and create the manager and staff PINs. Whoever opens it first sets them.
5. The table layout is already set; staff can change it in Seating, "Edit layout". In Settings, print the QR code.

If the Worker gets a different address, change it in `config.js`. If the pages move to another address, change `PAGE_ORIGIN` in `server/wrangler.jsonc`.

## Good to know

- **Test the networks:** the page also needs to reach `workers.dev`. Try it on mobile data and on the outlet's Wi-Fi before printing the QR code.
- **Two PINs:** the manager PIN opens everything. The staff PIN hides Settings and "Edit layout". PINs are stored scrambled on the server, never in this repository.
- **Encryption:** every saved record is encrypted with AES-256. The key (`DATA_KEY`) is created inside Cloudflare on the first build and is not in this repository. Do not delete it: saved data can't be read without it.
- **Forgotten manager PIN:** in Cloudflare, add a secret called `STAFF_PIN` to the Worker. It replaces the manager PIN.
- **Printed tickets:** the QR pop-up has "Print ticket", for 58 or 80 mm receipt printers installed on the staff device. Tick "Always print automatically" to print after each new guest. "Baby chair" is printed for guests who need one.
- **Reservations:** entered by staff only, on their own tab, and never part of the queue. The table is kept from 90 minutes before (`HOLD`); staff can still use it after a warning, and two bookings on one table are at least 2 hours apart (`STAY`), both in `server/src/index.js`. "Arrived" seats the guest directly. A reservation nobody marked counts as a no-show at the 04:00 reset. Deleted 14 days after its date.
- **Reminder:** every time the staff page opens it shows the printer and QR reminder first (`#gate` in `staff.html`).
- **WhatsApp:** guests write first. Their page has a button that opens the WhatsApp app to the outlet's reservation number (`OUTLET_WA` in `index.html`) with a message ready; they tap send. Staff then see a "Wants WhatsApp" tag and a WhatsApp button for that guest only, with a warning first (`waAsk`). Nothing is sent automatically. To switch it off: `OUTLET_WA=''` in `index.html` and `WHATSAPP=false` in `staff.html`.
- **Hidden buttons:** Call again, Edit, and WhatsApp on waiting guests are switched off in `staff.html`; change `SHOW` to bring them back.
- **Checking a number:** guests type their full phone number, or scan their QR.
- **Numbers and names:** a number only ever means the place in line (1, 2, 3…), on the staff list and on the guest's phone. It moves up and is not tied to a guest, so call guests by name.
- **Phone numbers:** staff see a number until the guest arrives, and until the 04:00 reset for cancelled and no-show guests, in case they still turn up. All of them are kept 14 days with name, pax, table and status on the Guests page (manager PIN), then erased from the app.
- **Direct printing on Android (off for now):** set `RAWBT` to `true` in `staff.html` to show the tick "Print straight through RawBT" in the QR pop-up. The ticket goes to the RawBT app as a picture and prints without the print screen.
- **Google Sheet:** `sheet-backup.gs` runs every hour with a key made in Settings. Tab Guests gets each finished day (Status: Arrived, Cancelled or No-show). Tab Reservations has one row per reservation, updated when it changes. Rows are never deleted. To refresh at once: menu Queue backup > Back up now.
- **New day:** the queue clears at 04:00 WIB, with any phone numbers left. The report keeps the name, pax, status and times for 90 days.
- **Late guests:** the guest screen turns red after 10 minutes. After 15 it turns grey, the guest is marked as a no-show and the table is released. Staff can still mark them as arrived, or put them back behind 6 groups.
- **Language:** English by default. Guests and staff can each choose EN or ID, and guest notifications follow the guest's choice.
- **Colours:** beige `#F5EAD9` and black `#010204`, from the Real Hakka logo files. They are set at the top of `style.css`.

No guest data is stored in this repository.

Font: Archivo (SIL Open Font License). QR code: qrcode-generator by Kazuhiko Arase (MIT).
