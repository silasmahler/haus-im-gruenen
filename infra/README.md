# Inquiry backend

`inquiry.yaml` is a CloudFormation stack with a Lambda Function URL (Node.js 22) that turns form POSTs into SES mails to the host.

Function URL: https://oc5gtsvhtqsgk6dudsuun5qk240erluc.lambda-url.eu-central-1.on.aws/

```sh
aws cloudformation deploy --region eu-central-1 --stack-name haus-im-gruenen-inquiry \
  --template-file infra/inquiry.yaml --capabilities CAPABILITY_IAM \
  --parameter-overrides Recipient=mail@ambergarten.com FeedbackRecipient=info@silas-mahler.de --tags Project=haus-im-gruenen
```

For tests, deploy with `Recipient=success@simulator.amazonses.com` (or `FeedbackRecipient=…` for the feedback route) and call the function with `aws lambda invoke`. Do not send test mails to the real recipient.

Request: `POST` JSON `{type:'urlaub'|'firma', name, company, email, phone, arrival, departure, guests, message, website, lang}`.
Required: name, email, arrival, departure (yyyy-mm-dd, departure >= arrival); company for `firma`. Guests: 1-3 (firma), 1-8 (urlaub), default 1.
`website` is a honeypot; if it is filled, the response is `{ok:true}` and no mail is sent.

Responses: `200 {ok:true}`, `400 {ok:false,error}` (e.g. `invalid:email`, `required:company`), `413` body > 10 KB (feedback: 32 KB), `405` non-POST, `500 {ok:false,error:'send_failed'}`.

## Feedback route (`/abstimmung`)

`POST` JSON `{type:'feedback', host, host_note, hero, hero_note, menu, menu_note, prices, cleaning, reviews, imprint, travel, other, website}`, all fields optional.
`host`, `hero`, `menu` must be `''`, `'ja'` or `'nein'` (else `400 invalid:<field>`); notes up to 2000 characters, text fields up to 4000.
The mail goes to `FeedbackRecipient` (default info@silas-mahler.de) with subject „Abstimmung Website: Antwort von Susanne“ and Reply-To `FeedbackReplyTo` (default mail@ambergarten.com). The inquiry route is unchanged.
The page reads `NEXT_PUBLIC_FEEDBACK_URL` (fallback `NEXT_PUBLIC_INQUIRY_URL`), so a preview build can enable it without activating the booking form.

## Belegungskalender (`infra/calendar/`, Stack `haus-im-gruenen-calendar`)

Eigener Stack neben der Anfrage-Lambda: DynamoDB-Tabelle + Lambda mit Function URL + EventBridge-Regel (alle 15 Min. iCal-Import).
Die Website liest die URL aus `NEXT_PUBLIC_CALENDAR_URL`; ohne sie zeigen /preise und /kontakt keinen Kalender und /verwaltung „noch nicht eingerichtet“.

Routen (`end` ist exklusiv = Abreisetag):

| Route | Zweck |
|---|---|
| `GET /belegung` | öffentlich, nur zusammengeführte belegte Zeiträume, keine Notizen/Quellen |
| `GET /ical/<token>/booking.ics` | Export für Booking.com: manuell + Traum-Ferienwohnungen |
| `GET /ical/<token>/traumferienwohnung.ics` | Export für Traum-Ferienwohnungen: manuell + Booking.com |
| `POST /login/code` `{email}` | Code per Mail (antwortet immer `ok`, auch für Adressen außerhalb der Allowlist) |
| `POST /login` `{email,code}` | liefert Session-Token |
| `GET /admin`, `POST /admin/bookings`, `DELETE /admin/bookings/<id>`, `POST /logout` | Verwaltung (Bearer-Token); importierte Buchungen sind schreibgeschützt |

Kein Echo: Jeder Export enthält nie die Buchungen des Portals, das ihn abruft.
Das Export-Token liegt nicht im Repo (Stack-Parameter `ExportToken`, NoEcho).

Deploy: `AWS_PROFILE=kreinn-mfa infra/calendar/deploy.sh [Key=Value …]` – nicht angegebene Parameter behalten ihren Wert.
Sofort-Import: Lambda mit `{"importNow":true}` aufrufen.

Für den Echtbetrieb fehlt noch:

1. `AdminEmails=<Susannes Adresse>` (kommagetrennt, mehrere möglich).
2. `LoginDelivery=ses` und SES-Absender `SenderAddress` verifizieren. Im Testmodus (`log`) steht der Code nur im CloudWatch-Log `/aws/lambda/haus-im-gruenen-calendar` („LOGIN-CODE (Testmodus…“).
3. `FeedBooking=` / `FeedTraumferienwohnung=` mit den Export-Links der Portale (Booking: Extranet → Raten & Verfügbarkeit → Kalender synchronisieren; Traum-Ferienwohnungen: Inserat bearbeiten → Synchronisation → „Belegungsplan exportieren“).
4. Unsere beiden `.ics`-Links im jeweiligen Portal als Import eintragen (Booking importiert etwa alle 2 Stunden).
