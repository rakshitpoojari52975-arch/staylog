/* StayLog · Supabase connection

   Both values below are meant to be public. The URL names the project; the
   publishable key identifies the app without authorising anything. What can
   actually be read or written is decided entirely by row-level security
   (supabase/stay/03-access.sql), which is why they can sit in a public
   repository.

   The SECRET key (sb_secret_… / service_role) bypasses every one of those
   policies. It must never appear in this file, this repository, or the app. */
window.STAYLOG_CLOUD = {
  url: 'https://fnpuswexdaeqebrordvv.supabase.co',
  publishableKey: 'sb_publishable_otiF0zEKxecVQh3SXvUdpQ_ZQb5VxnO',
  // Her login screen turns "sunitha" into "sunitha@staff.raayavasyam.invalid"
  staffEmailDomain: 'staff.raayavasyam.invalid',
  // A build for the App Store or Play Store (none yet: StayLog is a web app).
  // true = no price, no plan to buy and no word of where to buy one anywhere
  // in the app — the stores require their own in-app purchase (v75).
  storeBuild: false,
  // Push notifications: the PUBLIC half of the VAPID key pair (87 characters,
  // starts with B). Public by design, like the publishable key. Its PRIVATE
  // half is a Supabase secret (VAPID_PRIVATE_KEY) and never goes here or
  // anywhere in this repository. Blank = the menu says notifications are not
  // set up yet.
  vapidPublicKey: 'BK323IMnSHkhKGLf22615H2fOma9-qvhLb8ZKCRVPJvFZyJFv_IqY7MbCL0r-eTfWYVXcl19x9xIsb8ptbMCZPY',
};
