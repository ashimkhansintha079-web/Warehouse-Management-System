# Warehouse / Inventory Management System

Python backend (standard library only) + HTML / CSS / JavaScript frontend.
No `pip install` needed.

## Folder structure

```
warehouse/
├── server.py            <- backend (API + serves the web page)
├── data/
│   └── database.json    <- all data (created automatically if missing)
└── static/
    ├── index.html       <- page
    ├── style.css        <- design
    └── app.js           <- frontend logic
```

## Run (VS Code)

1. Open the `warehouse` folder in VS Code (File -> Open Folder).
2. Open the terminal (Ctrl + `) and run:

       python server.py

   (on some systems: `python3 server.py` or `py server.py`)
3. Open http://127.0.0.1:8000 in your browser.
4. Stop the server with Ctrl + C.

Different port:  `python server.py 5000`

Requires Python 3.8+.

## Features

- Products: add / edit / delete / search
- Stock In (supplier, notes) and Stock Out (customer, Paid/Unpaid, notes)
- Stock can never go negative; unknown products and bad input are rejected
- Current stock (product-wise), total stock value, low stock alerts
- Reports: today / specific date / date range, daily summary, paid vs unpaid
- Unpaid list with party-wise due and "Mark as Paid"
- Data is saved in data/database.json (back up this file to keep your data safe)
