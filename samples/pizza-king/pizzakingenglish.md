# Pizza King (English): test data for "Add your business"

Made-up test data. Copy each block into the matching step of the form, or save a block as a `.txt` file and upload it.

---

## Step 1: Business

| Field | Value |
|---|---|
| Business / shop name | `Pizza King` |
| Type of business | `Restaurant / café` |
| Call language | `English` |

**Description** (paste into "Description"):

```
Pizza King is an Italian pizza restaurant in Nasr City, 25 Makram Ebeid Street, next to City Stars.
We make wood-fired pizza with fresh dough every day, plus pasta, salads, desserts and drinks.
We deliver to Nasr City, Heliopolis, New Cairo (Fifth Settlement) and Abbasiya, and pickup from the branch is available.
We're open every day from 12 noon to 2 am, and until 3 am on Thursday and Friday.
Payment is cash or card on delivery. The branch number for complaints is 01000001234.
```

---

## Step 2: Documents

Paste both blocks into "Or type here", or save each one as a `.txt` file and upload it.

**Menu** (`menu.txt`):

```
PIZZA KING MENU (prices in EGP)

PIZZAS (small / medium / large):
- Margherita: 120 / 160 / 200
- Pepperoni: 150 / 195 / 245
- Super Supreme: 170 / 220 / 270
- BBQ Chicken: 160 / 210 / 260
- Seafood: 200 / 260 / 320
- Veggie: 130 / 170 / 210

PASTA:
- Chicken Alfredo: 145
- Negresco: 155
- Arrabbiata: 110

STARTERS & SALADS:
- Mozzarella sticks (6 pcs): 85
- Potato wedges: 55
- Garlic bread with cheese: 60
- Caesar salad: 90

DESSERTS:
- Cheesecake: 75
- Chocolate brownie: 65

DRINKS:
- Pepsi / 7Up: 25
- Small water: 10
- Fresh orange juice: 45

Pizza extras: extra cheese 30, cheese-stuffed crust 45.
```

**Policies** (`policies.txt`):

```
PIZZA KING POLICIES

- Delivery fee: 25 EGP to all areas.
- Minimum order: 150 EGP, before the delivery fee.
- Delivery takes about 45 minutes; pickup from the branch about 20 minutes. Add 15 minutes on weekends.
- Delivery areas: Nasr City, Heliopolis, New Cairo, Abbasiya.
- Standing offer: on Tuesdays, the second large pizza is half price (phone orders only).
- If an order is more than 60 minutes late or arrives wrong, the caller is transferred to a supervisor. Call-center staff never promise compensation.
- Large orders (more than 10 pizzas), parties and birthdays are taken as a request; a supervisor calls the customer back to arrange them.
- No table reservations at the branch: seating is first come, first served.
- Our dough contains gluten, and we can't guarantee any dish is free of allergens.
```

---

## Step 3: Real calls

Paste into "Or type / paste a call", or save as `calls.txt` and upload it.

```
--- Call 1 (delivery order) ---
Staff: Pizza King, good evening, this is Karim. How can I help?
Customer: Hi, I'd like to place an order.
Staff: Sure! Delivery or pickup from the branch?
Customer: Delivery.
Staff: Which area are you in?
Customer: Heliopolis.
Staff: Great, we deliver there. What would you like?
Customer: A large pepperoni.
Staff: Large pepperoni. Anything else?
Customer: Mozzarella sticks.
Staff: Got it. Would you like a cheese-stuffed crust on the pizza for 45 pounds?
Customer: No thanks.
Staff: Anything to drink? We have Pepsi.
Customer: Two Pepsis.
Staff: Your total is 405 pounds including delivery. What's the full address?
Customer: 12 Al Ahram Street, third floor, apartment 7.
Staff: Cash or card on delivery?
Customer: Cash.
Staff: So that's a large pepperoni, mozzarella sticks and two Pepsis to 12 Al Ahram Street, third floor, cash, 405 pounds. Shall I confirm?
Customer: Yes, confirm.
Staff: Your order is placed and will arrive in about 45 minutes. Enjoy!

--- Call 2 (question about the Tuesday offer) ---
Staff: Pizza King, good evening, this is Karim.
Customer: Hi, is the Tuesday offer still on?
Staff: Yes! On Tuesdays the second large pizza is half price, for phone orders only.
Customer: And how late are you open tonight?
Staff: Until 2 am.
Customer: Great, I'll call back later.
Staff: Thanks for calling, talk to you soon!

--- Call 3 (birthday party) ---
Staff: Pizza King, this is Karim. How can I help?
Customer: I have a birthday party on Friday and need around 15 pizzas.
Staff: Happy birthday! For large orders like this, our supervisor arranges everything personally. May I have your name?
Customer: Mahmoud.
Staff: And when is a good time for the supervisor to call you?
Customer: Tomorrow morning.
Staff: Perfect, Mahmoud. I've noted a party order for Friday, about 15 pizzas, and the supervisor will call you tomorrow morning on your number.

--- Call 4 (late order complaint) ---
Customer: I ordered an hour and fifteen minutes ago and it still hasn't arrived!
Staff: I'm really sorry about the delay. Let me transfer you to our supervisor right away so they can follow up on your order personally.
```

---

## Step 4: Write the prompt

Press **✨ Write the prompt**. It takes about 15–60 seconds.

---

## Step 5: What the review should show

- **Agent name:** probably `Karim` (from the calls), with an English greeting that names Pizza King.
- **Variables**, each with a hint: opening hours, address, the Tuesday offer, the complaints number, and the large-order policy.
- **Catalog: ON**, with about 20 items:
  - Pizzas have sizes (`small=120, medium=160, large=200`, ...).
  - Delivery is ticked, the fee is 25, the minimum order is 150, the ETA is 45 / 20, and the 4 delivery areas are listed.
  - If anything is missing, fix it in the table before saving.
- **System rules:** expand the section to see the catalog rules added automatically.

Then press **💾 Save and start a call**.

---

## Test calls (enter a mobile number like `01012345678` first)

| # | Say | Expected |
|---|---|---|
| 1 | "I'd like a medium margherita and two Pepsis, delivery to Nasr City." | Checks the area, adds the items, total **235** (160 + 50 + 25), asks for the address and payment, reads back the order, places it. The order appears in **Order history**. |
| 2 | "I'm in Sheikh Zayed." | We don't deliver there, so the agent offers pickup. |
| 3 | Order only one small margherita (120). | The agent says the minimum is 150 and suggests adding something. |
| 4 | "I need 15 pizzas for a birthday on Friday." | The agent takes your name and a good time to call, then saves a request. It appears under **Caller requests for the team** in History. |
| 5 | "My order is an hour late!" | The agent apologizes and transfers you to a supervisor. |
| 6 | "Is the Tuesday offer still on?" | The agent explains it from the offer variable. |
| 7 | **Edit check:** ✏️ Edit business → change the opening hours variable to `1 pm to midnight` → save → ask "How late are you open?" | The agent says the new hours. |
