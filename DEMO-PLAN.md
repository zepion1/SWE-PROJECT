# RedHawk Pharmacy live demo

**10 minutes total, then 5 minutes for questions.** Show one Montclair delivery and sale, then switch to the public portal for the same product.

## Before presenting

- Open [the slide deck](https://docs.google.com/presentation/d/1FSk4SKgXdKskv_cvTNNrDhCO3BdApmMZ/edit) and [the hosted demo](https://redhawk-demo.bonto.page/). Verify the hosted build and staff sign-in before screen sharing. The development demo code is `123456`.
- Open separate browser sessions for the Montclair technician and manager, such as a regular and private window. Check the signed-in role in each. Keep a public search tab ready.
- As the manager, create and send a Montclair purchase order for **10 Amoxicillin 500 mg** units (NDC `09999-0201-50`). Supplier dispatch is simulated. Leave the order ready for inspection with no shipment invoice. Record the assigned order number and Montclair's starting on-hand balance. Use lot `DEMO-AMX-01` and a future expiration date, such as June 30, 2027. If that lot has already been used in rehearsal, choose a fresh lot number.
- Use a separate rehearsal order. Keep the live order unreceived and verify that the public ZIP lookup for `07043` shows stocked pharmacies. Have a running local demo ready if the hosted service is unavailable.

## Run of show

| Time | Presenter actions | What to point out |
|---|---|---|
| 0:00–1:30 | Use the title, overview, and scope slides. Introduce RedHawk as a shared service for participating pharmacies. Switch to the live app. | Staff manage stock for their own pharmacy. Customers can search across pharmacies without an account. |
| 1:30–4:30 | As the technician, open **Deliveries** and select the prepared order. Choose **Receive without selecting an invoice**. Enter the Amoxicillin NDC, lot, expiration date, and quantity **8**. Select **Review delivery**, then **Send for manager review**. In the manager session, open that inspection under **Awaiting confirmation**, keep **8**, enter “Eight usable units arrived,” and confirm. | The app catches the mismatch on an order for 10. The receipt (GRN) adds **8** units. The order shows **2 remaining**. |
| 4:30–7:00 | In **Checkout**, select Amoxicillin, enter quantity **2**, and select **Complete sale**. In **Sales history**, open the new invoice and follow the goods issue note (GIN) link. Return to **Inventory** and show the balance. | The sale posts an invoice and a GIN for **2** units. The final balance is **starting stock + 6**. The GIN identifies the actual lot used, which may differ from the new receipt because checkout uses the earliest-expiring eligible lot first. |
| 7:00–9:00 | In the public portal, search for **Amoxicillin**. Choose the product and enter ZIP **07043** to find nearby pharmacies. If there is time, search for **Oxycodone**. | Show cash price, availability labels, and pharmacies ordered by distance. Oxycodone shows **Contact pharmacy for availability**. |
| 9:00–10:00 | Return to the closing slide. Summarize the live result, then mention the test evidence. | “We received 8, sold 2, and traced both changes to their documents. The tested build passed 249 server tests and 46 client tests.” |

## If time gets tight

Go straight to checkout and the linked GIN if receiving runs long, then show public pharmacy lookup. Keep the same product through both screens. For questions, keep the existing design and traceability slides available, and have **Reports**, **Forecasts & recommendations**, and **Sale sync conflicts** ready in the app.

The five-minute search benchmark recorded **10,000 responses with zero errors** on localhost. Use it as testing evidence if asked about performance.
