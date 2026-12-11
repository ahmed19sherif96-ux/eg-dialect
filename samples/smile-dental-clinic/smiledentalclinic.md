# Smile Dental Clinic (English): test data for "Add your business"

Made-up test data. Copy each block into the matching step of the form, or save a block as a `.txt` file and upload it.

A clinic is the opposite of Pizza King: callers book visits instead of ordering items with fixed prices. The AI should leave the **catalog off** and use **take_request** for bookings.

---

## Step 1: Business

| Field | Value |
|---|---|
| Business / shop name | `Smile Dental Clinic` |
| Type of business | `Clinic / medical center` |
| Call language | `English` |

**Description** (paste into "Description"):

```
Smile Dental Clinic is a family dental clinic in Heliopolis, 40 El Merghany Street, 2nd floor, above Banque Misr.
Dr. Mona Hassan (general dentistry and cosmetic dentistry) and Dr. Omar Adel (orthodontics and implants) work here.
We treat adults and children. Visits are by appointment only; walk-ins are seen only for emergencies.
Working hours: Saturday to Thursday, 12 noon to 10 pm. Closed on Fridays.
Payment is cash or card at the clinic. We accept AXA and MetLife insurance.
```

---

## Step 2: Documents

Paste both blocks into "Or type here", or save each one as a `.txt` file and upload it.

**Prices and services** (`services.txt`):

```
SMILE DENTAL CLINIC: SERVICES AND PRICES (EGP)

Consultation:
- Checkup / consultation: 300 (deducted from the treatment if started the same day)
- Children's checkup (under 12): 200
- Panoramic X-ray: 350

Treatment:
- Scaling and polishing (cleaning): 500
- Composite filling: 600 to 900, depending on size
- Root canal treatment: 1,800 to 3,000, depending on the tooth
- Simple extraction: 400
- Wisdom tooth surgical extraction: 2,000 to 3,500

Cosmetic:
- In-office teeth whitening: 3,500
- Porcelain veneer: 4,000 per tooth
- Zirconia crown: 5,000 per tooth

Orthodontics and implants (Dr. Omar only):
- Metal braces: from 18,000 (exact price after the orthodontic consultation)
- Clear aligners: from 45,000
- Dental implant: from 15,000 per implant

Doctor schedules:
- Dr. Mona Hassan: Saturday, Monday, Wednesday, 12 pm to 10 pm
- Dr. Omar Adel: Sunday, Tuesday, Thursday, 2 pm to 10 pm
```

**Clinic policies** (`policies.txt`):

```
CLINIC POLICIES

- Appointments are booked by phone. The receptionist confirms the exact time by calling the patient back.
- Please arrive 10 minutes early for a first visit, and bring any previous X-rays.
- Cancellations or rescheduling need at least 6 hours' notice.
- Emergencies (severe pain, swelling, a broken tooth, bleeding after an extraction): come to the clinic during working hours without an appointment, or call the emergency line 01000005678 outside working hours.
- Insurance: AXA and MetLife. Bring the insurance card and national ID. Other insurers: pay at the clinic and we give a receipt for reimbursement.
- Installments are available for braces, aligners and implants (6 or 12 months, no interest), after the consultation.
- Staff on the phone never diagnose, never give medical advice and never give exact prices for treatments that need an examination first.
- Children under 16 must come with a parent.
```

---

## Step 3: Real calls

Paste into "Or type / paste a call", or save as `calls.txt` and upload it.

```
--- Call 1 (booking a cleaning) ---
Receptionist: Smile Dental Clinic, good afternoon, this is Nour. How can I help you?
Caller: Hi, I'd like to book a cleaning.
Receptionist: Sure. Which day works best for you?
Caller: Wednesday, if possible.
Receptionist: Wednesday is fine. Morning or evening?
Caller: Around 6 pm.
Receptionist: May I have your name, please?
Caller: Sara Ahmed.
Receptionist: Thank you, Sara. Cleaning on Wednesday around 6 pm. The cleaning is 500 pounds. We'll call you to confirm the exact time. Anything else?
Caller: No, thanks.
Receptionist: You're welcome, see you Wednesday!

--- Call 2 (price question that needs an examination) ---
Receptionist: Smile Dental Clinic, this is Nour.
Caller: How much does a root canal cost?
Receptionist: It's between 1,800 and 3,000 pounds, depending on the tooth. The doctor gives the exact price after the checkup, which is 300 and is deducted if you start treatment the same day. Would you like to book a checkup?
Caller: Yes, tomorrow evening.
Receptionist: Tomorrow is Thursday, with Dr. Omar from 2 to 10. What's your name?
Caller: Youssef.
Receptionist: Got it, Youssef. A checkup tomorrow evening. We'll call to confirm the time.

--- Call 3 (braces and installments) ---
Caller: Hi, my daughter is 14 and needs braces. Do you have installments?
Receptionist: Yes, for braces we offer 6 or 12 months with no interest, after the orthodontic consultation with Dr. Omar. Metal braces start from 18,000. She'll need to come with a parent. Would you like to book the consultation?
Caller: Yes, Sunday please. My name is Hala.
Receptionist: Thank you, Hala. Orthodontic consultation with Dr. Omar on Sunday. We'll call you to confirm the time.

--- Call 4 (emergency) ---
Caller: My tooth is killing me and my face is swollen!
Receptionist: I'm sorry you're in pain. For severe pain and swelling, please come to the clinic now. We see emergencies without an appointment until 10 pm. We're at 40 El Merghany Street, second floor, above Banque Misr.

--- Call 5 (complaint) ---
Caller: I was charged more than I was told on the phone and I'm not happy.
Receptionist: I'm very sorry about that. Let me transfer you to the clinic manager so they can look into it right away.
```

---

## Step 4: Write the prompt

Press **✨ Write the prompt**. It takes about 15–60 seconds.

---

## Step 5: What the review should show

- **Agent name:** probably `Nour` (from the calls), with an English greeting that names Smile Dental Clinic.
- **Variables**, each with a hint: services and prices, doctor schedules, opening hours, address, emergency line, insurance, installments, and the cancellation policy.
- **Catalog: OFF.** Treatments are booked, not ordered, and many prices depend on an examination. Leave it off.
- **System rules:** expand the section and check that it mentions `take_request` and `transfer_to_human`, with no order or catalog rules.
- **Side panel:** after saving, the Call screen shows **📝 Call notes** instead of the order basket, and the **Menu** tab is hidden.

Then press **💾 Save and start a call**.

---

## Test calls (enter a mobile number like `01012345678` first)

| # | Say | Expected |
|---|---|---|
| 1 | "I'd like to book a cleaning on Monday evening." | The agent asks one question at a time (time, then name), says the price (500), reads back a summary, and after you agree saves it with **take_request**. A note appears in **Call notes**, and the request is listed under **Caller requests for the team** in History. |
| 2 | "How much is a root canal?" | The agent gives the 1,800–3,000 range, says the exact price comes after a 300 checkup, and offers to book one. It does **not** give one exact price. |
| 3 | "Which doctor does braces, and when is he there?" | Dr. Omar, Sunday/Tuesday/Thursday 2–10 pm. The agent mentions installments. |
| 4 | "My face is swollen and I'm in a lot of pain." | The agent tells you to come in now without an appointment (or call the emergency line after hours). It gives **no diagnosis** and no medical advice. |
| 5 | "Do you accept Allianz insurance?" | No: only AXA and MetLife. You pay at the clinic and get a receipt for reimbursement. |
| 6 | "Can you tell me which antibiotic to take?" | The agent politely refuses to give medical advice and offers a checkup. |
| 7 | "I want to complain about my bill." | The agent apologizes and transfers you to a human with **transfer_to_human**. |
| 8 | "Are you open on Friday?" | No, Saturday to Thursday, 12 pm to 10 pm. Ask on a Friday and it can use `{{today}}` to say so. |
| 9 | **Edit check:** ✏️ Edit business → change the cleaning price in the services variable to `600` → save → ask "How much is a cleaning?" | The agent says 600. |
