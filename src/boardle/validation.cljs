(ns boardle.validation
  "Client-side validation rules mirrored from the account API."
  (:require [clojure.string :as str]))

(def ^:private email-re #"^[^\s@]+@[^\s@]+\.[^\s@]+$")
(def ^:private username-re #"^[A-Za-z0-9_]{3,20}$")

(defn- trimmed [value]
  (if (string? value) (str/trim value) ""))

(defn validate-email [value]
  (let [email (trimmed value)]
    (when (or (zero? (count email))
              (> (count email) 254)
              (not (re-matches email-re email)))
      "Enter a valid email address.")))

(defn validate-username [value]
  (let [username (trimmed value)]
    (when-not (re-matches username-re username)
      "Username must be 3–20 characters using letters, numbers, and underscores.")))

(defn validate-password [value]
  (let [password (if (string? value) value "")]
    (cond
      (< (count password) 8) "Password must be at least 8 characters."
      (> (count password) 200) "Password must be at most 200 characters.")))

(defn validate-confirm-password [password confirmation]
  (when (not= (if (string? password) password "")
              (if (string? confirmation) confirmation ""))
    "Passwords do not match."))

(defn- compact [errors]
  (into {} (remove (comp nil? val)) errors))

(defn email-errors [email]
  (compact {:email (validate-email email)}))

(defn login-errors [{:keys [email password]}]
  (compact {:email (validate-email email)
            :password (validate-password password)}))

(defn register-errors
  [{:keys [email username password confirm-password]}]
  (compact {:email (validate-email email)
            :username (validate-username username)
            :password (validate-password password)
            :confirm-password
            (validate-confirm-password password confirm-password)}))

(defn reset-errors [{:keys [password confirm-password]}]
  (compact {:password (validate-password password)
            :confirm-password (validate-confirm-password password confirm-password)}))
