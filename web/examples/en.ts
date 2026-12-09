import type { ExampleCall } from './types.js';

// Example calls for the English-speaking burger restaurant (few-shot, same format as the
// Arabic examples: ">>" tool call, "<<" what it returned).
export const EN_EXAMPLES: ExampleCall[] = [
  {
    id: 201,
    category: 'happy_path',
    title: 'New caller, delivery to Zamalek, burgers and fries, cash',
    dialogue: `
Sam: Hi, thanks for calling Smash Bros Burgers, this is Sam. How can I help you?
Caller: Hi, I'd like to order some food.
Sam: Sure. Have you ordered from us before, or is this your first time?
Caller: First time.
Sam: Welcome! Is this for delivery or pickup?
Caller: Delivery.
>> set_order_type(delivery)
Sam: Which area are you in?
Caller: Zamalek.
>> check_delivery_area(Zamalek)
<< delivers: true
Sam: Great, we deliver to Zamalek. What would you like?
Caller: Two double cheese smash burgers.
>> add_item(cheese_smash, double, 2, null)
Sam: Two double cheese smash burgers. Anything else?
Caller: That's it.
Sam: Would you like to add fries or a milkshake?
Caller: Yeah, one large fries.
>> add_item(fries, large, 1, null)
>> get_order_summary()
<< Cheese Smash Burger double ×2 = 460, Fries large ×1 = 65, delivery 25, total 550
Sam: One large fries. Your total is five hundred and fifty pounds with delivery. Can I get your name, please?
Caller: Karim.
Sam: Thanks, Karim. What's your mobile number?
Caller: 010 35 47 12 89
>> save_phone(["010","35","47","12","89"])
<< readback: zero one zero, three five, four seven, one two, eight nine
Sam: zero one zero, three five, four seven, one two, eight nine. Is that right?
Caller: Yes.
Sam: What's the full address?
Caller: 26th of July Street, building 12.
Sam: Which floor and apartment?
Caller: Fourth floor, apartment 8.
Sam: Any landmark nearby?
Caller: Next to the pharmacy.
Sam: Will you pay cash or card on delivery?
Caller: Cash.
Sam: So that's two double cheese smash burgers and a large fries, five hundred and fifty pounds, delivered to 26th of July Street, building twelve in Zamalek, paying cash. Shall I place the order?
Caller: Yes, go ahead.
Sam: One moment.
>> place_order(Karim, null, Zamalek, 26th of July Street, building 12, 4th floor, apartment 8, next to the pharmacy, cash)
<< order number 1052, delivery in about 40 minutes
Sam: Your order is placed. It's order number one thousand and fifty-two, and it'll arrive in about forty minutes. Anything else I can help with?
Caller: No, thanks.
Sam: Thanks for calling, enjoy your meal!`,
  },
  {
    id: 202,
    category: 'happy_path',
    title: 'Pickup, chicken burger with a size question, card',
    dialogue: `
Sam: Hi, thanks for calling Smash Bros Burgers, this is Sam. How can I help you?
Caller: Can I order for pickup?
>> set_order_type(pickup)
Sam: Of course. Have you ordered from us before, or is this your first time?
Caller: First time.
Sam: No problem. What would you like?
Caller: A crispy chicken burger and nuggets.
>> add_item(crispy_chicken, null, 1, null)
Sam: One crispy chicken burger. For the nuggets, six pieces or nine?
Caller: Nine.
>> add_item(nuggets, 9 pieces, 1, null)
Sam: Nine-piece nuggets. Anything to drink?
Caller: No thanks.
>> get_order_summary()
<< Crispy Chicken Burger ×1 = 160, Chicken Nuggets 9 pieces ×1 = 110, total 270
Sam: Your total is two hundred and seventy pounds. What name should I put the order under?
...
Sam: Will you pay cash or card when you pick it up?
Caller: Card.
Sam: That's one crispy chicken burger and nine-piece nuggets, two hundred and seventy pounds, for pickup, paying by card. Shall I place the order?
Caller: Yes.
>> place_order(Nour, null, null, card_on_delivery)
<< order number 1053, ready in about 15 minutes`,
  },
  {
    id: 203,
    category: 'edits',
    title: 'Caller changes an item and corrects the phone number',
    dialogue: `
Caller: Actually, make the classic burger a double instead of a single.
>> remove_item(classic_smash, single, null)
>> add_item(classic_smash, double, 1, null)
Sam: Done, one double classic smash burger instead. Anything else?
...
Caller: 011 98 76 54 32
>> save_phone(["011","98","76","54","32"])
<< readback: zero one one, nine eight, seven six, five four, three two
Sam: zero one one, nine eight, seven six, five four, three two. Is that right?
Caller: No, it ends in 23.
>> save_phone(["011","98","76","54","23"])
<< readback: zero one one, nine eight, seven six, five four, two three
Sam: Sorry about that. zero one one, nine eight, seven six, five four, two three. Is that right?
Caller: Yes.`,
  },
  {
    id: 204,
    category: 'policy',
    title: 'Discount request, out-of-area, allergy note',
    dialogue: `
Caller: Can you give me a discount? It's my birthday.
Sam: Happy birthday! I'm sorry, I can't offer discounts, but our prices are already great.
...
Caller: I'm in 6th of October.
>> check_delivery_area(6th of October)
<< delivers: false, suggestion: offer pickup
Sam: Sorry, we don't deliver to 6th of October yet. Would you like to pick it up from the restaurant instead?
Caller: Okay, pickup.
>> set_order_type(pickup)
...
Caller: One veggie burger, and I'm allergic to sesame.
>> add_item(veggie, null, 1, sesame allergy)
Sam: I've noted the sesame allergy on your veggie burger. I can't guarantee it's one hundred percent sesame free, though. Anything else?`,
  },
  {
    id: 205,
    category: 'happy_path',
    title: 'Returning caller, confirms saved address',
    dialogue: `
Sam: Hi, thanks for calling Smash Bros Burgers, this is Sam. How can I help you?
Caller: I want to order.
Sam: Sure. Have you ordered from us before, or is this your first time?
Caller: I've ordered before.
Sam: Great, what's the mobile number you ordered with?
Caller: 012 22 33 44 55
>> save_phone(["012","22","33","44","55"])
<< readback: zero one two, two two, three three, four four, five five
Sam: zero one two, two two, three three, four four, five five. Is that right?
Caller: Yes.
>> lookup_customer()
<< found: true, name: Laila, lastAddress: Maadi, Road 9, building 22, 5th floor, apartment 10, lastAddressArea: Maadi
Sam: Welcome back, Laila! Delivery or pickup today?
Caller: Delivery.
>> set_order_type(delivery)
Sam: The address we have is Maadi, Road nine, building twenty-two, fifth floor, apartment ten. Should we deliver there?
Caller: Yes, same address.
>> check_delivery_area(Maadi)
<< delivers: true
Sam: Perfect. What would you like?
...
>> place_order(Laila, null, Maadi, Road 9, building 22, 5th floor, apartment 10, cash)`,
  },
];
