# RedHawk Pharmacy live demo

**10 minutes total, then 5 minutes for questions.** Show one Montclair delivery and sale, then switch to the public portal for the same product.

## Before presenting

- Open [the slide deck](https://docs.google.com/presentation/d/1FSk4SKgXdKskv_cvTNNrDhCO3BdApmMZ/edit) and [the hosted demo](https://redhawk-demo.bonto.page/). After a database reset, run `npm run db:seed` in the Bonto terminal to restore the demo accounts and stock. Verify the hosted build and staff sign-in before screen sharing. The development demo code is `123456`.
- Open separate browser sessions for the Montclair technician and manager, such as a regular and private window. Use the manager session for setup and the technician session for receiving and checkout. Keep a public search tab ready.
- As the manager, create and send a Montclair purchase order for **10 Amoxicillin 500 mg** units (NDC `09999-0201-50`). Supplier dispatch is simulated. On the order, select **Record purchase invoice**. Use invoice number `DEMO-PI-01`, today’s date, and **10 units** at the order’s unit price and tax. Save the invoice and leave the order unreceived. Record the assigned order number and Montclair's starting on-hand balance. Use lot `DEMO-AMX-01` and a future expiration date, such as June 30, 2027. If that lot has already been used in rehearsal, choose a fresh lot number.
- Use a separate rehearsal order. Keep the live order unreceived and verify that the public ZIP lookup for `07043` shows stocked pharmacies. Have a running local demo ready if the hosted service is unavailable.

- Rehearse once with all four speakers and a timer. Use one screen share and agree on handoffs in advance. At projector size, check that the slide diagrams and the app’s field labels, quantities, status, and document numbers are readable. Set browser zoom before the demo and keep it steady.
- Pick the slides you will actually speak to. Use the overview and objectives for context, one design point to explain how stock is tracked, and the closing slide for the result. Keep detailed diagrams and traceability tables available for questions.

## Run of show

The speaker assignments below are suggested. All four team members should speak during the timed presentation.

| Time | Speaker | Presenter actions | What to point out |
|---|---|---|---|
| 0:00–2:00 | Maria | State the full project title, then use the overview and objectives slides. Introduce the pharmacy and customer sides before handing off to the live app. | Pharmacy staff need to know what stock each location has and why it changed. Customers need to know where a medication is available and what it costs. Our goals were accurate inventory by lot, reliable receiving and checkout, support for replenishment decisions, and accessible medication information. |
| 2:00–4:30 | Marko | As the technician, open **Deliveries**, select the prepared order and invoice **DEMO-PI-01**, then enter the Amoxicillin NDC, lot, expiration date, and quantity **10**. Select **Review delivery**, then **Confirm and receive**. Open the receipt or return to the order. | Point to the **Received** status, **0 remaining**, and the goods received note (GRN) for **10**. Show the lot and quantity so everyone can see what went into stock. |
| 4:30–7:00 | Ryan | In **Checkout**, select Amoxicillin, enter **2** using the keypad, and select **Complete sale**. In **Sales history**, open the invoice and follow its goods issue note (GIN) link. Return to **Inventory**. | Point to the invoice total, the **2 units issued**, and the ending balance of **starting stock + 8**. The GIN names the lot actually used. Checkout chooses the earliest-expiring eligible lot. |
| 7:00–9:00 | Samuel | In the public portal, search **Amoxicillin**, choose the product, and enter ZIP **07043** to find nearby pharmacies. | Point to the cash price, availability label, and pharmacy names in distance order. Customers can do this without signing in. |
| 9:00–10:00 | Samuel | Return to the closing slide and connect the demo results back to the objectives. | “Receiving and checkout updated the same inventory, and the receipt and issue documents explain the final balance. The customer portal showed where the same medication was available. Managers also have forecasts and reorder suggestions for replenishment.” Mention the verified test totals if time permits. |

## If time gets tight

Go straight to checkout and the linked GIN if receiving runs long, then show public pharmacy lookup. Keep the same product through both screens. For questions, keep the design and traceability slides available. In the app, have delivery discrepancy review, reports, forecasts and recommendations, and offline checkout ready to show if asked. A search for Oxycodone can illustrate the **Contact pharmacy for availability** message.

The tested build passed **249 server tests and 46 client tests**. The five-minute search benchmark recorded **10,000 responses with zero errors** on localhost. Use it as testing evidence if asked about performance.
