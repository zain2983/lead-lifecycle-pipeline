const contact = $ref.getcontact.contact
return String(contact?.associations?.companies?.results?.[0]?.id ?? '')