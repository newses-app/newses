ALTER TABLE "access_keys" DROP CONSTRAINT "access_keys_user_purpose_key";--> statement-breakpoint
ALTER TABLE "access_keys" ADD COLUMN "subscription_id" integer;--> statement-breakpoint
ALTER TABLE "access_keys" ADD COLUMN "category_id" integer;--> statement-breakpoint
ALTER TABLE "access_keys" ADD COLUMN "label_id" integer;--> statement-breakpoint
ALTER TABLE "access_keys" ADD COLUMN "special" text;--> statement-breakpoint
ALTER TABLE "access_keys" ADD CONSTRAINT "access_keys_subscription_id_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."subscriptions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_keys" ADD CONSTRAINT "access_keys_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_keys" ADD CONSTRAINT "access_keys_label_id_labels_id_fk" FOREIGN KEY ("label_id") REFERENCES "public"."labels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_keys" ADD CONSTRAINT "access_keys_user_target_key" UNIQUE NULLS NOT DISTINCT("user_id","purpose","subscription_id","category_id","label_id","special");--> statement-breakpoint
ALTER TABLE "access_keys" ADD CONSTRAINT "access_keys_target_check" CHECK (CASE "access_keys"."purpose"
        WHEN 'published' THEN num_nonnulls("access_keys"."subscription_id", "access_keys"."category_id", "access_keys"."label_id", "access_keys"."special") = 0
        WHEN 'stream' THEN num_nonnulls("access_keys"."subscription_id", "access_keys"."category_id", "access_keys"."label_id", "access_keys"."special") = 1
          AND ("access_keys"."special" IS NULL OR "access_keys"."special" IN ('all', 'fresh', 'starred', 'recentlyRead', 'uncategorized'))
        ELSE false END);