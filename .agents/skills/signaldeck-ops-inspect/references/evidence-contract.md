# Evidence contract

Do not treat a `verified` inventory entry as proof of a restore.

## Check semantics

The application roles are the services whose rendered Compose image follows the stack's version variable (`SIGNALDECK_VERSION`); plugin services run the same image repository but are pinned by their own variables, so they are not application roles. Discovery errors (missing project, ambiguous required container or an `app` image that does not follow the version variable) surface as an unavailable snapshot.
