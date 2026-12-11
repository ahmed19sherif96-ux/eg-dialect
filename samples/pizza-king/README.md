# Pizza King: test data for "Add your business"

Made-up data for testing the add-business form from start to finish. Upload the files or copy their text into the steps below.

| Step | What to enter |
|---|---|
| 1. Business | **Name** `بيتزا كينج` · **Type** `مطعم / كافيه` · **Language** `عربي مصري` · **Description** from `01-business.txt` (or upload the file) |
| 2. Documents | Upload `02-menu.txt` and `02-policies.txt` |
| 3. Real calls | Upload `03-calls.txt` |
| 4. Write the prompt | Press **✨ اكتب الـprompt** |

## What the review step (5) should show
- **Catalog: ON**, with about 20 items. The pizzas have sizes (صغير/وسط/كبير). Delivery fee 25, minimum order 150, ETA 45/20, areas: مدينة نصر، مصر الجديدة، التجمع الخامس، العباسية.
- **Variables** such as opening hours, address, the Tuesday offer, and the complaints phone number, each with a hint.
- An agent name (probably كريم, taken from the calls) and an Egyptian Arabic greeting.

## Test calls after saving (mobile e.g. 01012345678)
1. **Order:** "عايز بيتزا مارجريتا وسط واتنين بيبسي توصيل مدينة نصر". The agent should check the area, add the items, say the total (160 + 50 + 25 = 235), take the address and payment, confirm, and place the order. Then check **سجل الطلبات**.
2. **Area outside delivery:** "أنا في الشيخ زايد". The agent should offer pickup.
3. **Under the minimum:** one small margherita (120). The agent should mention the 150 minimum.
4. **Big party:** "عايز ١٥ بيتزا لعيد ميلاد". The agent should save a request with `take_request` (it shows under طلبات العملاء للفريق).
5. **Complaint:** "الأوردر اتأخر ساعة". The agent should transfer to a supervisor.
6. **Edit test:** change the opening hours variable, save, and ask "فاتحين لحد إمتى؟". The agent should say the new hours.
