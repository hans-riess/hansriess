from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("academic", "0076_profile_show_projects"),
    ]

    operations = [
        migrations.AddField(
            model_name="profile",
            name="show_poster",
            field=models.BooleanField(
                default=True,
                help_text="Show the poster tile in the home page's row of icons. It opens /poster/.",
            ),
        ),
    ]
