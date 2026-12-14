def legacy:
  test("^module\\.platform\\.(" +
    "aws_(vpc\\.main|internet_gateway\\.main|subnet\\.(public|private)|eip\\.nat|nat_gateway\\.main|" +
    "route(_table|_table_association)?\\.(public|private)|security_group\\.(lambda|database)|" +
    "db_(instance|subnet_group)\\.main|" +
    "lambda_function\\.(api|media_cleanup|migrate|import)|" +
    "lambda_permission\\.(api_gateway|media_cleanup_schedule)|" +
    "cloudwatch_log_group\\.(api|media_cleanup|migrate|import)|" +
    "iam_role\\.(lambda|import)|iam_role_policy\\.(app|import)|" +
    "iam_role_policy_attachment\\.(basic|vpc|import))" +
    ")\\[(0|1|\"logs\"|\"vpc\")\\]$");

# Runner paths may differ. Only accept a path change for an identical Lambda ZIP.
def identical_bundle:
  .type == "aws_lambda_function" and .change.actions == ["update"]
  and (.change.before.source_code_hash | type == "string")
  and ((.change.before | del(.filename, .last_modified))
    == (.change.after | del(.filename, .last_modified)));

[.resource_changes[]? |
  select(.mode == "managed" and .change.actions != ["no-op"] and (identical_bundle | not))] as $changes
| if $preparing then
    $changes | all(
      .address == "module.platform.aws_db_instance.main[0]"
      and .change.actions == ["update"]
      and .change.after.deletion_protection == false
      and .change.after.skip_final_snapshot == true
      and ((.change.before | del(.deletion_protection, .skip_final_snapshot))
        == (.change.after | del(.deletion_protection, .skip_final_snapshot)))
    )
  else
    .output_changes.database_phase.after == "retired"
    and .output_changes.using_dynamodb.after == true
    and .output_changes.maintenance_mode.after == false
    and ($changes | all((.address | legacy) and .change.actions == ["delete"]))
  end
