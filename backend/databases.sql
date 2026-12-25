-- Each service owns its own database, so no single transaction can cover a whole payment.
CREATE DATABASE app;
CREATE DATABASE payer;
CREATE DATABASE payee;
