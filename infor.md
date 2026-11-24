InfinityFree database setup

Create a MySQL database in the InfinityFree control panel, then copy
config.php.example to config.php on the server and fill in the database
host, database name, username, and password there.

Set APP_SETUP_KEY to a private random value with at least 32 characters.
Do not put database credentials or the setup key in this file, in source
control, or in a publicly accessible file. Do not upload this document.
Rotate any credentials that were previously stored here.