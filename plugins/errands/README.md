# Errands

Thirteen playbooks that help a bot run personal errands carefully, on real websites:

- subscriptions-and-bills, shopping, travel, events-and-leisure, home-services
- health-admin, personal-finance, privacy-and-accounts, documents-and-forms
- calendar, inbox, food-and-groceries, learning-and-study

Each one is a short set of rules for that kind of errand. For example, the subscriptions
playbook says to find where billing is really managed, read the fee before cancelling, and
check afterwards that renewal is off, because a "request received" email can leave it running.

The playbooks don't grant any permission. Payments still need the user's approval.

## Install

In Rakazo, import a plugin from GitHub and paste this folder's address:
`https://github.com/AlexMakesC0de/rakazo/tree/custom/plugins/errands`

## Source

Adapted from [Nod](https://github.com/n8n-io/nod) by n8n, under the Apache License 2.0.
See [NOTICE](NOTICE) for what changed.
