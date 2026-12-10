# RedHawk Pharmacy live demo

**10 minutes total, then 5 minutes for questions.** Show one Montclair delivery and sale, then switch to the public portal for the same product.

## Before presenting

- Open [the slide deck](https://docs.google.com/presentation/d/1FSk4SKgXdKskv_cvTNNrDhCO3BdApmMZ/edit) and [the hosted demo](https://redhawk-demo.bonto.page/). After a database reset, run `npm run db:seed` in the Bonto terminal to restore the demo accounts and stock. Verify the hosted build and staff sign-in before screen sharing. The development demo code is `123456`.
- Open separate browser sessions for the Montclair technician and manager, such as a regular and private window. Use the manager session for setup and the technician session for receiving and checkout. Keep a public search tab ready.
- As the manager, create and send a Montclair purchase order for **10 Amoxicillin 500 mg** units (NDC `09999-0201-50`). Supplier dispatch is simulated. On the order, select **Record purchase invoice**. Use invoice number `DEMO-PI-01`, today’s date, and **10 units** at the order’s unit price and tax. Save the invoice and leave the order unreceived. Record the assigned order number and Montclair's starting on-hand balance. Use lot `DEMO-AMX-01` and a future expiration date, such as June 30, 2027. If that lot has already been used in rehearsal, choose a fresh lot number.
- Use a separate rehearsal order. Keep the live order unreceived and verify that the public ZIP lookup for `07043` shows stocked pharmacies. Have a running local demo ready if the hosted service is unavailable.

## Run of show

| Time | Presenter actions | What to point out |
|---|---|---|
| 0:00–2:00 | Use the title, overview, and scope slides. Introduce RedHawk as a shared service for participating pharmacies. Switch to the live app. | Staff manage stock for their own pharmacy. Customers can search across pharmacies without an account. |
| 2:00–4:30 | As the technician, open **Deliveries**, select the prepared order, and select invoice **DEMO-PI-01**. Enter the Amoxicillin NDC, lot, expiration date, and quantity **10**. Select **Review delivery**, then **Confirm and receive**. Open the receipt or return to the purchase order to show the result. | The delivery matches the order and invoice. One goods received note (GRN) adds **10** units, and the order shows **Received** with **0 remaining**. |
| 4:30–7:00 | In **Checkout**, select Amoxicillin, enter quantity **2**, and select **Complete sale**. In **Sales history**, open the new invoice and follow the goods issue note (GIN) link. Return to **Inventory** and show the balance. | The sale posts an invoice and a GIN for **2** units. The final balance is **starting stock + 8**. The GIN identifies the actual lot used, which may differ from the new receipt because checkout uses the earliest-expiring eligible lot first. |
| 7:00–9:00 | In the public portal, search for **Amoxicillin**. Choose the product and enter ZIP **07043** to find nearby pharmacies. | Show cash price, availability labels, and pharmacies ordered by distance. |
| 9:00–10:00 | Return to the closing slide. Summarize the live result, then mention the test evidence. | “We received 10, sold 2, and traced both changes to their documents. The tested build passed 249 server tests and 46 client tests.” |

## If time gets tight

Go straight to checkout and the linked GIN if receiving runs long, then show public pharmacy lookup. Keep the same product through both screens. For questions, keep the design and traceability slides available. In the app, have delivery discrepancy review, reports, forecasts and recommendations, and offline checkout ready to show if asked. A search for Oxycodone can illustrate the **Contact pharmacy for availability** message.

The five-minute search benchmark recorded **10,000 responses with zero errors** on localhost. Use it as testing evidence if asked about performance.
